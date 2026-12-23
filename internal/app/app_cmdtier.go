package app

// Behaviour-based risk tiers for remote command execution.
// The rules below describe normal/scoped trust. Explicit one-hour full trust
// is applied separately in app_cli.go and retains the host self-destruction guard.
//
// This file replaces the previous "unoverridable blocklist + confirm everything
// else" policy with a graded classification. The motivation is that the old
// shape had the weights backwards: the regex blocklist was the only layer that
// could not be switched off, yet it is the least accurate one, while the native
// confirmation dialog — the layer that actually carries the security guarantee —
// could be disabled wholesale by a profile trust window. A trust window
// therefore left a regex list as the sole defence, which is not what it was
// designed for.
//
// The classifier scores a command on three axes instead of one:
//
//   - reversibility  — can the effect be undone? Decides whether a command may
//     enter the unattended auto-approve lane, where an audit trail is the only
//     remaining control.
//   - confidentiality — a credential read is perfectly reversible (no byte
//     changes) yet its consequence cannot be recalled, so an audit trail cannot
//     compensate. Independent of tier, never covered by a trust window.
//   - external visibility — an effect that leaves this machine (a push, a
//     publish, a DNS record) is not "reversible" in any useful sense once
//     someone else has observed it.
//
// Tiers:
//
//	T0 tierObserve      pure observation                  never prompts
//	T1 tierRecoverable  local, scoped, recoverable change auto in trust window
//	T2 tierBounded      bounded destruction                auto in trust window;
//	                    undecidable or external            always one click
//	T3 tierCritical     irreversible / self-lock /        immediate click,
//	                    credential / external            never batched
//
// Two rules keep the classifier honest about its own limits:
//
//  1. Anything it cannot statically resolve (command substitution, variable
//     expansion, base64, eval, a pipe into a shell, an unknown binary) is
//     floored at T2 and, unlike the rest of T2, is never covered by a trust
//     window. Undecidable never means "probably fine".
//  2. A privilege wrapper (sudo/doas) is a risk amplifier, not a tier. It can
//     only raise a classification, never lower it, and it removes the implicit
//     "this would have failed on permissions anyway" assumption. `sudo
//     systemctl restart myapp` stays T1; `sudo rm -rf /` is T3 because of its
//     target, not because of sudo.
//
// The tier is computed from the maximum over every command segment and every
// nested shell level, so a single dangerous statement inside an otherwise
// harmless script raises the whole request.

import (
	"fmt"
	"path"
	"strings"

	"gxShell/backend/i18n"
)

type commandTier int

const (
	tierObserve     commandTier = 0
	tierRecoverable commandTier = 1
	tierBounded     commandTier = 2
	tierCritical    commandTier = 3
)

func (t commandTier) String() string {
	switch t {
	case tierObserve:
		return "T0"
	case tierRecoverable:
		return "T1"
	case tierBounded:
		return "T2"
	default:
		return "T3"
	}
}

// Label returns a short human-readable tier name for dialogs and audit records.
func (t commandTier) Label() string {
	switch t {
	case tierObserve:
		return "read-only"
	case tierRecoverable:
		return "recoverable change"
	case tierBounded:
		return "bounded destructive"
	default:
		return "critical"
	}
}

func (t commandTier) labelForLanguage(language string) string {
	if !isChineseLanguage(language) {
		return t.Label()
	}
	switch t {
	case tierObserve:
		return "只读操作"
	case tierRecoverable:
		return "可恢复变更"
	case tierBounded:
		return "有限破坏性操作"
	default:
		return "高危操作"
	}
}

type riskCategory string

const (
	// T3 subtypes.
	riskIrreversible riskCategory = "irreversible" // T3-a storage destruction
	riskSelfLock     riskCategory = "self-lock"    // T3-b lose access to the host
	riskCredential   riskCategory = "credential"   // T3-c secret exposure
	riskExternal     riskCategory = "external"     // T3-d unrecallable outside state
	riskPublish      riskCategory = "publish"      // T3-d subset: public and permanent

	// Lower-tier categories, used for audit records and colouring.
	riskUndecidable riskCategory = "undecidable"
	riskDestructive riskCategory = "destructive"
	riskPersistence riskCategory = "persistence"
	riskExposure    riskCategory = "exposure"
	riskWrite       riskCategory = "write"
	riskObserve     riskCategory = "observe"
)

// riskFinding records one reason the classifier assigned a tier. Start/End are
// byte offsets into the original command text for the token that drove the
// decision, or -1 when the finding is not anchored to a single token.
type riskFinding struct {
	Tier     commandTier
	Category riskCategory
	Reason   string
	Target   string
	Start    int
	End      int
}

type riskAssessment struct {
	Tier     commandTier
	Findings []riskFinding
	Spans    []riskSpan
}

func (r riskAssessment) hasCategory(category riskCategory) bool {
	for _, finding := range r.Findings {
		if finding.Category == category {
			return true
		}
	}
	return false
}

// topFinding returns the finding that set the overall tier.
func (r riskAssessment) topFinding() (riskFinding, bool) {
	best := riskFinding{Tier: -1}
	for _, finding := range r.Findings {
		if finding.Tier > best.Tier {
			best = finding
		}
	}
	if best.Tier < 0 {
		return riskFinding{}, false
	}
	return best, true
}

// riskLines renders short action explanations for native approval dialogs and
// the synchronized in-app card. Include T1 because an untrusted T1 request also
// prompts and should explain its effect before the user decides.
func (r riskAssessment) riskLines() []string {
	return r.riskLinesForLanguage("")
}

func (r riskAssessment) riskLinesForLanguage(language string) []string {
	seen := map[string]bool{}
	lines := make([]string, 0, len(r.Findings))
	for _, finding := range r.Findings {
		if finding.Tier < tierRecoverable {
			continue
		}
		line := finding.Reason
		if isChineseLanguage(language) {
			line = riskReasonZH(finding)
		}
		if finding.Target != "" {
			separator := ": "
			if isChineseLanguage(language) {
				separator = "："
			}
			line += separator + truncate(finding.Target, 160)
		}
		if seen[line] {
			continue
		}
		seen[line] = true
		lines = append(lines, line)
	}
	return lines
}

// isChineseLanguage keeps the classifier's local name for the shared predicate.
// The definition lives in backend/i18n so the backend packages that render their
// own messages (websites, scheduler) cannot drift from it.
func isChineseLanguage(language string) bool { return i18n.Chinese(language) }

// riskReasonZH turns the classifier's detailed English reason into a short
// Chinese action statement. Category fallbacks are intentional: newly added
// classifier rules still produce an entirely Chinese explanation even before a
// more specific wording is added here.
func riskReasonZH(finding riskFinding) string {
	reason := strings.ToLower(finding.Reason)
	switch finding.Category {
	case riskIrreversible:
		switch {
		case strings.Contains(reason, "format"), strings.Contains(reason, "filesystem signature"), strings.Contains(reason, "partition table"):
			return "格式化或重写存储结构"
		case strings.Contains(reason, "overwrite"), strings.Contains(reason, "raw data"), strings.Contains(reason, "block device"):
			return "不可逆地覆盖数据"
		default:
			return "不可逆地删除数据或资源"
		}
	case riskSelfLock:
		switch {
		case strings.Contains(reason, "power"), strings.Contains(reason, "halt"), strings.Contains(reason, "reboot"):
			return "关闭或重启服务器，当前连接会中断"
		case strings.Contains(reason, "network"), strings.Contains(reason, "routing"), strings.Contains(reason, "firewall"), strings.Contains(reason, "interface"), strings.Contains(reason, "address"):
			return "修改网络或防火墙配置，可能中断当前连接"
		case strings.Contains(reason, "service"):
			return "停止或重启远程访问服务，可能中断当前连接"
		case strings.Contains(reason, "password"), strings.Contains(reason, "account"), strings.Contains(reason, "user"), strings.Contains(reason, "group"), strings.Contains(reason, "sudoers"), strings.Contains(reason, "permission"), strings.Contains(reason, "credential"), strings.Contains(reason, "ssh"), strings.Contains(reason, "login"):
			return "修改账户、权限或登录配置，可能导致失去访问权限"
		default:
			return "修改关键系统配置，可能导致失去访问权限"
		}
	case riskCredential:
		if strings.Contains(reason, "sends") {
			return "将凭据发送到当前服务器之外"
		}
		return "读取、修改或可能暴露凭据"
	case riskPublish:
		return "向公共位置发布内容"
	case riskExternal:
		switch {
		case strings.Contains(reason, "dns"):
			return "修改公共 DNS 记录"
		case strings.Contains(reason, "publish"), strings.Contains(reason, "remote"):
			return "向外部系统发布内容或变更"
		case strings.Contains(reason, "infrastructure"):
			return "修改外部基础设施状态"
		case strings.Contains(reason, "cluster"):
			return "修改外部集群状态"
		default:
			return "修改外部系统状态或向外发送数据"
		}
	case riskPersistence:
		return "修改开机启动或登录时自动运行的配置"
	case riskExposure:
		return "修改网络暴露范围或访问策略"
	case riskDestructive:
		switch {
		case reason == "deletes files":
			return "删除文件"
		case strings.Contains(reason, "delete"), strings.Contains(reason, "remove"), strings.Contains(reason, "drop"), strings.Contains(reason, "erase"):
			return "删除现有文件、数据或资源"
		case strings.Contains(reason, "overwrite"), strings.Contains(reason, "truncate"), strings.Contains(reason, "rewrite"), strings.Contains(reason, "replace"), strings.Contains(reason, "discard"):
			return "覆盖、截断或丢弃现有数据"
		case strings.Contains(reason, "stop"), strings.Contains(reason, "kill"), strings.Contains(reason, "signal"), strings.Contains(reason, "evict"), strings.Contains(reason, "unmount"):
			return "停止进程、服务或正在运行的工作负载"
		default:
			return "修改或中断现有运行状态"
		}
	case riskWrite:
		switch {
		case strings.Contains(reason, "removes rebuildable"):
			return "删除可重新生成的构建产物"
		case strings.Contains(reason, "removes a temporary"):
			return "删除临时文件或目录"
		case strings.Contains(reason, "writes a filesystem path"):
			return "写入文件系统路径"
		case strings.Contains(reason, "writes a file"), strings.Contains(reason, "standard output"):
			return "写入文件或输出内容"
		case strings.Contains(reason, "edit"):
			return "修改文件内容"
		case strings.Contains(reason, "permission"):
			return "修改单个路径的权限"
		case strings.Contains(reason, "start") && strings.Contains(reason, "service"):
			return "启动或重启服务"
		case strings.Contains(reason, "container"):
			return "启动或修改容器"
		case strings.Contains(reason, "install"), strings.Contains(reason, "update"), strings.Contains(reason, "dependencies"):
			return "安装、更新或管理软件依赖"
		case strings.Contains(reason, "build"):
			return "运行构建"
		case strings.Contains(reason, "test"):
			return "运行测试"
		case strings.Contains(reason, "archive"):
			return "创建归档文件"
		case strings.Contains(reason, "working directory"):
			return "切换这条命令的工作目录"
		case strings.Contains(reason, "repository"), strings.Contains(reason, "branch"):
			return "修改本地代码仓库"
		default:
			return "写入或修改本地文件和运行状态"
		}
	case riskUndecidable:
		switch {
		case strings.Contains(reason, "target"), strings.Contains(reason, "destination"), strings.Contains(reason, "path"):
			return "操作目标无法仅根据命令文本确定"
		case strings.Contains(reason, "shell expansion"):
			return "在远程服务器解析 Shell 展开，实际行为无法预先确定"
		case strings.Contains(reason, "interpreter"), strings.Contains(reason, "shell"), strings.Contains(reason, "executable"), strings.Contains(reason, "command"), strings.Contains(reason, "wrapper"):
			return "执行无法仅根据命令文本判断实际行为的程序"
		case strings.Contains(reason, "network transfer"):
			return "传输数据或修改远程目标，具体影响无法预先确定"
		case strings.Contains(reason, "database") || strings.Contains(reason, "sql"):
			return "执行数据库操作，具体影响无法预先确定"
		default:
			return "执行无法仅根据命令文本判断实际行为的操作"
		}
	case riskObserve:
		return "读取系统信息，可能使用较高权限"
	default:
		return "执行需要确认的操作"
	}
}

func (r *riskAssessment) add(finding riskFinding) {
	if finding.Tier > r.Tier {
		r.Tier = finding.Tier
	}
	r.Findings = append(r.Findings, finding)
}

// approvalStrength is how hard a human must work to authorize a command.
type approvalStrength int

const (
	approvalNone  approvalStrength = iota // no prompt at all
	approvalClick                         // one native Allow/Deny click
)

// requiredApproval maps a classification plus the profile's trust state onto a
// confirmation strength.
//
// A trust window covers T1 outright and the bounded-destruction half of T2
// (the tierBounded case spells out the two categories that stay outside it).
// It deliberately does not cover T3: its purpose is unattended low-risk work,
// not blanket authority. Every T3 request receives its own immediate native
// click and never joins a batch.
func (r riskAssessment) requiredApproval(trusted bool) approvalStrength {
	switch r.Tier {
	case tierObserve:
		return approvalNone
	case tierRecoverable:
		if trusted {
			return approvalNone
		}
		return approvalClick
	case tierBounded:
		// A trust window covers bounded destruction: the blast radius is scoped
		// and the audit trail can account for it after the fact, which is the
		// bargain the window exists to make. Two halves of the tier are outside
		// that bargain, both because an audit trail cannot compensate for them:
		//
		//   - undecidable — rule 1 above floors everything the classifier cannot
		//     statically resolve at T2, so auto-approving the whole tier would
		//     hand the window every obfuscated, substituted or piped-into-a-shell
		//     command precisely because it could not be read, turning "I could
		//     not tell" into "probably fine".
		//   - external — the effect has already left this machine. A push or a
		//     DNS change cannot be recalled once someone else has observed it,
		//     so there is nothing for the audit record to undo.
		if trusted && !r.hasCategory(riskUndecidable) && !r.hasCategory(riskExternal) {
			return approvalNone
		}
		return approvalClick
	default:
		return approvalClick
	}
}

const maxTierRecursionDepth = 8

// classifyCommandForMode applies the standard POSIX classifier unless the
// target profile explicitly opted into minimal network-device "raw-cli" mode.
// In raw-cli mode, only single-line read-only diagnostic commands (show/display/
// ping/tracert/traceroute) without mutation or credential-exposing keywords are
// T0; everything else requires explicit approval, and disruptive or
// credential-dumping commands escalate to T3.
func classifyCommandForMode(command, cliMode string) riskAssessment {
	if strings.TrimSpace(cliMode) != "raw-cli" {
		return classifyCommand(command)
	}
	trimmed := strings.TrimSpace(command)
	if trimmed == "" {
		return riskAssessment{Tier: tierObserve}
	}
	lower := strings.ToLower(trimmed)
	fields := strings.Fields(lower)
	firstWord := ""
	if len(fields) > 0 {
		firstWord = fields[0]
	}
	isDisruptiveWord := func(word string) bool {
		switch word {
		case "reboot", "reload", "reset", "format", "erase", "delete", "factory":
			return true
		default:
			return false
		}
	}
	for _, word := range fields {
		if isDisruptiveWord(word) || strings.HasPrefix(word, "startup") {
			return riskAssessment{
				Tier: tierCritical,
				Findings: []riskFinding{{
					Tier:     tierCritical,
					Category: riskIrreversible,
					Reason:   "disruptive network-device command",
					Start:    0,
					End:      len(trimmed),
				}},
			}
		}
	}
	// Network-device running/startup config dumps routinely include passwords,
	// SNMP communities, and pre-shared keys, so they must never auto-approve as T0.
	credentialMarkers := []string{
		"running-config", "startup-config", "current-configuration", "saved-configuration",
		"private-config", "crypto key", "snmp-server", "aaa",
	}
	for _, marker := range credentialMarkers {
		if strings.Contains(lower, marker) {
			return riskAssessment{
				Tier: tierCritical,
				Findings: []riskFinding{{
					Tier:     tierCritical,
					Category: riskCredential,
					Reason:   "reads network-device configuration that may contain credentials",
					Start:    0,
					End:      len(trimmed),
				}},
			}
		}
	}
	// Network-device CLIs commonly abbreviate these commands. They still dump
	// the same credential-bearing configuration as their long forms.
	if rawCLIReadsConfiguration(lower, fields) {
		return riskAssessment{
			Tier: tierCritical,
			Findings: []riskFinding{{
				Tier: tierCritical, Category: riskCredential,
				Reason: "reads network-device configuration that may contain credentials",
				Start:  0, End: len(trimmed),
			}},
		}
	}
	hasChain := strings.ContainsAny(trimmed, "\r\n;|&`") || strings.Contains(trimmed, "$(")
	isReadOnlyVerb := firstWord == "show" || firstWord == "display" || firstWord == "ping" || firstWord == "tracert" || firstWord == "traceroute"
	mutationTerms := []string{" redirect", " tee ", " save", " write", " undo ", " no ", " configure", " system-view", " >"}
	if !hasChain && isReadOnlyVerb && len(fields) >= 2 {
		safe := true
		for _, bad := range mutationTerms {
			if strings.Contains(lower, bad) {
				safe = false
				break
			}
		}
		if safe {
			return riskAssessment{
				Tier: tierObserve,
				Findings: []riskFinding{{
					Tier:     tierObserve,
					Category: riskObserve,
					Reason:   "read-only network-device command",
					Start:    0,
					End:      len(trimmed),
				}},
			}
		}
	}
	return riskAssessment{
		Tier: tierBounded,
		Findings: []riskFinding{{
			Tier:     tierBounded,
			Category: riskUndecidable,
			Reason:   "non-read-only network-device command",
			Start:    0,
			End:      len(trimmed),
		}},
	}
}

func rawCLIReadsConfiguration(lower string, fields []string) bool {
	if len(fields) < 2 {
		return false
	}
	first := fields[0]
	second := strings.Trim(fields[1], "-_")
	switch first {
	case "show":
		return second == "run" || second == "running" || second == "start" || second == "startup" || second == "conf" || second == "config"
	case "display":
		return second == "current" || second == "cur" || second == "saved" || second == "save" || second == "conf" || second == "config"
	default:
		return false
	}
}

// classifyCommand assigns a risk tier to a shell command. It never returns an
// error: an input it cannot understand is classified tierBounded, because
// "unparseable" is a risk signal rather than a reason to allow.
func classifyCommand(command string) riskAssessment {
	assessment := riskAssessment{Tier: tierObserve}
	if strings.TrimSpace(command) == "" {
		return assessment
	}

	// The confidentiality axis runs first and independently of any verb. A
	// credential read is lexically a plain `cat`, so a verb-driven walk would
	// classify it as observation.
	appendCredentialFindings(&assessment, command, 0)
	if match := cliForkBombPattern.FindStringIndex(command); match != nil {
		assessment.add(riskFinding{Tier: tierCritical, Category: riskIrreversible, Reason: "fork bomb", Target: command[match[0]:match[1]], Start: match[0], End: match[1]})
	}

	// Preserve the historical fast path exactly: only a single bare read-only
	// command with no shell machinery qualifies as T0. Everything else is at
	// least T1, which keeps the long-standing invariant that no injected or
	// obfuscated command is ever classified as read-only.
	if isReadOnlyCommand(command) {
		if assessment.Tier < tierObserve {
			assessment.Tier = tierObserve
		}
		if len(assessment.Findings) == 0 {
			assessment.add(riskFinding{Tier: tierObserve, Category: riskObserve, Reason: "read-only observation", Start: -1, End: -1})
		}
		assessment.Spans = collectRiskSpans(command, assessment.Findings)
		return assessment
	}

	if start, end, fragment, ok := opaqueShellExpansion(command); ok {
		assessment.add(riskFinding{
			Tier: tierBounded, Category: riskUndecidable,
			Reason: "shell expansion is resolved only on the remote host", Target: fragment,
			Start: start, End: end,
		})
	}

	classifyCommandInto(&assessment, command, 0, 0, false)

	// Multiple shell segments are at least T1 even when every individual
	// segment only observes state. This preserves the historical rule that a
	// compound shell program never enters the no-prompt read-only shortcut.
	if assessment.Tier < tierRecoverable && len(nonEmptyShellSegments(command)) > 1 {
		assessment.Tier = tierRecoverable
	}
	assessment.Spans = collectRiskSpans(command, assessment.Findings)
	return assessment
}

// opaqueShellExpansion locates shell syntax whose value cannot be established
// from the request text. Single-quoted dollars/backticks are literals; outside
// single quotes they can choose a command or target at runtime and therefore
// floor the request at T2.
func opaqueShellExpansion(command string) (start, end int, fragment string, ok bool) {
	var quote byte
	escaped := false
	for i := 0; i < len(command); i++ {
		ch := command[i]
		if escaped {
			escaped = false
			continue
		}
		if ch == '\\' && quote != '\'' {
			escaped = true
			continue
		}
		if quote == '\'' {
			if ch == '\'' {
				quote = 0
			}
			continue
		}
		if quote == '"' {
			if ch == '"' {
				quote = 0
				continue
			}
		} else if ch == '\'' || ch == '"' {
			quote = ch
			continue
		}
		if ch == '*' || ch == '?' {
			return i, i + 1, command[i : i+1], true
		}
		if ch != '$' && ch != '`' {
			continue
		}
		end = i + 1
		if ch == '$' && end < len(command) && (command[end] == '(' || command[end] == '{') {
			end++
		}
		return i, end, command[i:end], true
	}
	if quote != 0 || escaped {
		return 0, len(command), strings.TrimSpace(command), true
	}
	return 0, 0, "", false
}

func nonEmptyShellSegments(command string) [][2]int {
	segments := make([][2]int, 0, 2)
	for _, span := range shellSegmentRanges(command) {
		if strings.TrimSpace(command[span[0]:span[1]]) != "" {
			segments = append(segments, span)
		}
	}
	return segments
}

// classifyCommandInto walks one shell level. offset is the byte position of
// command within the original request text so findings can point at real spans.
func classifyCommandInto(assessment *riskAssessment, command string, offset, depth int, privileged bool) {
	if depth > maxTierRecursionDepth {
		assessment.add(riskFinding{
			Tier: tierBounded, Category: riskUndecidable,
			Reason: "nested shell is too deep to analyse", Start: -1, End: -1,
		})
		return
	}

	// Pipe-into-interpreter is invisible to a per-segment walk because the pipe
	// is also the segment separator, so detect it on the raw text.
	if match := pipeIntoInterpreter(command); match != "" {
		assessment.add(riskFinding{
			Tier: tierBounded, Category: riskUndecidable,
			Reason: "output is piped into an interpreter", Target: match, Start: -1, End: -1,
		})
	}

	classifyCompoundWorkingDirectory(assessment, command, offset)

	for _, span := range shellSegmentRanges(command) {
		text := command[span[0]:span[1]]
		if strings.TrimSpace(text) == "" {
			continue
		}
		classifySegment(assessment, text, offset+span[0], depth, privileged)
	}
}

// classifyCompoundWorkingDirectory closes the gap between path classification
// and shell state. A relative target is normally scoped to an unknown remote
// cwd, but after an explicit `cd /...` in the same shell program it can be
// resolved. Without this pass, `cd / && rm -rf etc` looked like an ordinary
// bounded delete even though it removes /etc.
func classifyCompoundWorkingDirectory(assessment *riskAssessment, command string, offset int) {
	cwd := ""
	lastEnd := -1
	for _, span := range shellSegmentRanges(command) {
		segment := command[span[0]:span[1]]
		if strings.TrimSpace(segment) == "" {
			continue
		}
		if lastEnd >= 0 && !workingDirectoryFlowsAcross(command[lastEnd:span[0]]) {
			cwd = ""
		}
		lastEnd = span[1]

		tokens := tokenizeCommand(segment)
		if len(tokens) == 0 {
			continue
		}
		for i := range tokens {
			tokens[i].Start += offset + span[0]
			tokens[i].End += offset + span[0]
		}
		index, privileged, _ := skipPrivilegeWrappers(tokens)
		if index >= len(tokens) {
			cwd = ""
			continue
		}
		verbToken := tokens[index]
		verb := shellCommandName(verbToken.Text)
		ctx := &segmentCtx{
			assessment: assessment,
			verb:       verb,
			verbToken:  verbToken,
			args:       tokens[index+1:],
			privileged: privileged,
		}

		if verb == "cd" {
			operands := ctx.operands()
			if len(operands) == 0 || strings.ContainsAny(operands[0].Text, "$`") {
				cwd = ""
				continue
			}
			target := operands[0].Text
			if strings.HasPrefix(target, "/") {
				cwd = path.Clean(target)
			} else if cwd != "" && !strings.HasPrefix(target, "~") {
				cwd = path.Join(cwd, target)
			} else {
				cwd = ""
			}
			continue
		}
		if cwd == "" {
			continue
		}

		var targets []cmdToken
		switch verb {
		case "rm", "rmdir":
			targets = ctx.operands()
		case "find":
			if strings.Contains(strings.ToLower(ctx.joinedArgs()), "-delete") {
				targets = findSearchRoots(ctx.args)
			}
		}
		for i := range targets {
			token := targets[i]
			if strings.HasPrefix(token.Text, "/") || strings.HasPrefix(token.Text, "~") || strings.ContainsAny(token.Text, "$`") {
				continue
			}
			addResolvedDestructivePathFinding(ctx, path.Join(cwd, token.Text), &token)
		}
	}
}

func workingDirectoryFlowsAcross(separator string) bool {
	trimmed := strings.TrimSpace(separator)
	if trimmed == "" || trimmed == ";" || trimmed == "&&" {
		return true
	}
	// A newline is a sequence operator just like ';'. Pipes, `||`, and a
	// background `&` execute in a context where the previous cd is not known to
	// affect the next command.
	return strings.Trim(trimmed, "\r\n;") == ""
}

func addResolvedDestructivePathFinding(c *segmentCtx, resolved string, token *cmdToken) {
	verdict := classifyTargetPath(resolved)
	switch verdict.Class {
	case pathFilesystemRoot, pathBlockDevice, pathHomeRoot, pathSystemConfig, pathServicePayload:
		c.add(tierCritical, riskIrreversible, "destructive target resolves to a critical path", verdict.Display, token)
	case pathCredentialStore, pathSSHDir, pathBootPersistence:
		c.add(tierCritical, riskSelfLock, "destructive target resolves to credentials or access configuration", verdict.Display, token)
	}
}

func classifySegment(assessment *riskAssessment, segment string, offset, depth int, privileged bool) {
	tokens := tokenizeCommand(segment)
	if len(tokens) == 0 {
		return
	}
	for i := range tokens {
		tokens[i].Start += offset
		tokens[i].End += offset
	}

	// Redirections are part of the segment and can destroy or create data
	// regardless of the verb.
	classifyRedirections(assessment, tokens)

	index, priv, opaqueContext := skipPrivilegeWrappers(tokens)
	privileged = privileged || priv
	if opaqueContext {
		assessment.add(riskFinding{
			Tier: tierBounded, Category: riskUndecidable,
			Reason: "execution wrapper or environment changes program behaviour", Target: tokens[0].Text,
			Start: tokens[0].Start, End: tokens[0].End,
		})
	}
	if index >= len(tokens) {
		if !opaqueContext {
			assessment.add(riskFinding{
				Tier: tierBounded, Category: riskUndecidable,
				Reason: "execution wrapper has no explicit command", Target: tokens[0].Text,
				Start: tokens[0].Start, End: tokens[0].End,
			})
		}
		return
	}
	verbToken := tokens[index]
	verb := shellCommandName(verbToken.Text)

	// A nested shell (`bash -c '...'`) is analysed as its own command so that
	// the inner statements, not the wrapper, decide the tier.
	if isShellCommandName(verb) {
		if inner, ok := nestedShellScript(tokens[index:]); ok {
			classifyCommandInto(assessment, inner.Text, inner.Offset, depth+1, privileged)
			return
		}
		// A shell with no -c payload reads its program from stdin, which this
		// classifier cannot see.
		assessment.add(riskFinding{
			Tier: tierBounded, Category: riskUndecidable,
			Reason: "shell reads its program from stdin", Target: verb,
			Start: verbToken.Start, End: verbToken.End,
		})
		return
	}

	ctx := &segmentCtx{
		assessment: assessment,
		verb:       verb,
		verbToken:  verbToken,
		args:       tokens[index+1:],
		privileged: privileged,
		depth:      depth,
	}
	classifyVerb(ctx)
}

// segmentCtx carries one resolved command invocation through the verb rules.
type segmentCtx struct {
	assessment *riskAssessment
	verb       string
	verbToken  cmdToken
	args       []cmdToken
	privileged bool
	depth      int
}

func (c *segmentCtx) add(tier commandTier, category riskCategory, reason string, target string, token *cmdToken) {
	finding := riskFinding{Tier: tier, Category: category, Reason: reason, Target: target, Start: -1, End: -1}
	if token != nil {
		finding.Start = token.Start
		finding.End = token.End
	} else {
		finding.Start = c.verbToken.Start
		finding.End = c.verbToken.End
	}
	// A privilege wrapper may only raise a tier, never lower one. It also lifts
	// pure observation to T1: files that are readable only as root are usually
	// protected for a reason, and reading them unattended deserves a record.
	if c.privileged && finding.Tier == tierObserve {
		finding.Tier = tierRecoverable
		finding.Reason = finding.Reason + " as root"
	}
	c.assessment.add(finding)
}

// flagSet returns the short and long flags present in the argument list.
func (c *segmentCtx) flagSet() map[string]bool {
	flags := map[string]bool{}
	for _, arg := range c.args {
		text := arg.Text
		if text == "--" {
			break
		}
		if strings.HasPrefix(text, "--") {
			name := strings.TrimPrefix(text, "--")
			if eq := strings.Index(name, "="); eq >= 0 {
				name = name[:eq]
			}
			flags["--"+name] = true
			continue
		}
		if strings.HasPrefix(text, "-") && len(text) > 1 {
			for _, r := range text[1:] {
				flags["-"+string(r)] = true
			}
		}
	}
	return flags
}

func (c *segmentCtx) hasFlag(names ...string) bool {
	flags := c.flagSet()
	for _, name := range names {
		if flags[name] {
			return true
		}
	}
	return false
}

// operands returns the non-flag arguments, i.e. the objects acted upon.
func (c *segmentCtx) operands() []cmdToken {
	operands := make([]cmdToken, 0, len(c.args))
	passthrough := false
	for _, arg := range c.args {
		if !passthrough {
			if arg.Text == "--" {
				passthrough = true
				continue
			}
			if strings.HasPrefix(arg.Text, "-") && len(arg.Text) > 1 {
				continue
			}
			if strings.HasPrefix(arg.Text, ">") || strings.HasPrefix(arg.Text, "<") {
				continue
			}
		}
		if arg.Text == "" {
			continue
		}
		operands = append(operands, arg)
	}
	return operands
}

// subcommand returns the first operand, which for tools like git/apt/docker
// selects the actual behaviour.
func (c *segmentCtx) subcommand() string {
	for _, arg := range c.args {
		if strings.HasPrefix(arg.Text, "-") {
			continue
		}
		return strings.ToLower(arg.Text)
	}
	return ""
}

func (c *segmentCtx) joinedArgs() string {
	parts := make([]string, 0, len(c.args))
	for _, arg := range c.args {
		parts = append(parts, arg.Text)
	}
	return strings.Join(parts, " ")
}

// classifyRedirections scores `>` and `>>` targets. Truncation destroys existing
// content, so it is bounded destruction unless the target is a rebuildable
// artifact or a temporary file; appending only adds.
func classifyRedirections(assessment *riskAssessment, tokens []cmdToken) {
	for i, token := range tokens {
		text := token.Text
		if !strings.HasPrefix(text, ">") {
			continue
		}
		append := strings.HasPrefix(text, ">>")
		target := strings.TrimLeft(text, ">")
		targetToken := token
		if strings.TrimSpace(target) == "" && i+1 < len(tokens) {
			targetToken = tokens[i+1]
			target = targetToken.Text
		}
		if strings.TrimSpace(target) == "" {
			continue
		}
		verdict := classifyTargetPath(target)
		switch verdict.Class {
		case pathBlockDevice:
			assessment.add(riskFinding{
				Tier: tierCritical, Category: riskIrreversible,
				Reason: "writes directly to a block device", Target: verdict.Display,
				Start: targetToken.Start, End: targetToken.End,
			})
		case pathSystemConfig:
			assessment.add(riskFinding{
				Tier: tierCritical, Category: riskSelfLock,
				Reason: "writes into a system path", Target: verdict.Display,
				Start: targetToken.Start, End: targetToken.End,
			})
		case pathBootPersistence:
			assessment.add(riskFinding{
				Tier: tierBounded, Category: riskPersistence,
				Reason: "writes a path that runs on boot or login", Target: verdict.Display,
				Start: targetToken.Start, End: targetToken.End,
			})
		case pathUnresolvable:
			assessment.add(riskFinding{
				Tier: tierBounded, Category: riskUndecidable,
				Reason: "redirect target cannot be resolved", Target: verdict.Display,
				Start: targetToken.Start, End: targetToken.End,
			})
		default:
			if append || verdict.Class == pathTemp || verdict.Class == pathArtifact {
				assessment.add(riskFinding{
					Tier: tierRecoverable, Category: riskWrite,
					Reason: "writes a file", Target: verdict.Display,
					Start: targetToken.Start, End: targetToken.End,
				})
				continue
			}
			assessment.add(riskFinding{
				Tier: tierBounded, Category: riskDestructive,
				Reason: "truncates an existing file", Target: verdict.Display,
				Start: targetToken.Start, End: targetToken.End,
			})
		}
	}
}

// skipPrivilegeWrappers advances to the command behind common wrappers. The
// third result marks wrappers or assignment prefixes that can change which
// program runs or how it behaves; callers floor those requests at T2 even when
// the inner command looks read-only.
func skipPrivilegeWrappers(tokens []cmdToken) (int, bool, bool) {
	privileged := false
	opaqueContext := false
	i := 0
	for i < len(tokens) {
		name := shellCommandName(tokens[i].Text)
		switch name {
		case "sudo":
			privileged = true
			i++
			var risky bool
			i, risky = skipWrapperOptions(tokens, i, map[string]bool{
				"-u": true, "--user": true, "-g": true, "--group": true,
				"-h": true, "--host": true, "-p": true, "--prompt": true,
				"-C": true, "--close-from": true, "-T": true, "--command-timeout": true,
				"-r": true, "--role": true, "-t": true, "--type": true,
				"-D": true, "--chdir": true,
			}, map[string]bool{"-E": true, "--preserve-env": true, "-D": true, "--chdir": true})
			opaqueContext = opaqueContext || risky
			continue
		case "doas":
			privileged = true
			i++
			i, _ = skipWrapperOptions(tokens, i,
				map[string]bool{"-u": true, "-C": true}, nil)
			continue
		case "env":
			opaqueContext = true
			i++
			i, _ = skipWrapperOptions(tokens, i, map[string]bool{
				"-u": true, "--unset": true, "-C": true, "--chdir": true, "-S": true, "--split-string": true,
			}, nil)
			continue
		case "timeout":
			i++
			i, _ = skipWrapperOptions(tokens, i, map[string]bool{
				"-k": true, "--kill-after": true, "-s": true, "--signal": true,
			}, nil)
			if i < len(tokens) { // duration
				i++
			}
			continue
		case "nice":
			i++
			i, _ = skipWrapperOptions(tokens, i, map[string]bool{"-n": true, "--adjustment": true}, nil)
			continue
		case "ionice":
			i++
			i, _ = skipWrapperOptions(tokens, i, map[string]bool{
				"-c": true, "--class": true, "-n": true, "--classdata": true,
				"-p": true, "--pid": true, "-P": true, "--pgid": true, "-u": true, "--uid": true,
			}, nil)
			continue
		case "stdbuf":
			i++
			i, _ = skipWrapperOptions(tokens, i, map[string]bool{
				"-i": true, "--input": true, "-o": true, "--output": true, "-e": true, "--error": true,
			}, nil)
			continue
		case "time":
			i++
			i, _ = skipWrapperOptions(tokens, i, map[string]bool{
				"-f": true, "--format": true, "-o": true, "--output": true,
			}, nil)
			continue
		case "exec":
			i++
			i, _ = skipWrapperOptions(tokens, i, map[string]bool{"-a": true}, nil)
			continue
		case "command", "setsid":
			i++
			i, _ = skipWrapperOptions(tokens, i, nil, nil)
			if name == "setsid" {
				opaqueContext = true
			}
			continue
		case "nohup":
			opaqueContext = true
			i++
			i, _ = skipWrapperOptions(tokens, i, nil, nil)
			continue
		default:
			// An environment-assignment prefix (FOO=bar cmd) is also a wrapper.
			if isEnvironmentAssignment(tokens[i].Text) {
				opaqueContext = true
				i++
				continue
			}
			return i, privileged, opaqueContext
		}
	}
	return i, privileged, opaqueContext
}

// skipWrapperOptions consumes options for one already-consumed wrapper. An
// option in valueOptions consumes the following token only when its value was
// not attached with '=' or to a short option. riskyOptions are transparent to
// parsing but make the execution context opaque (for example sudo -E).
func skipWrapperOptions(tokens []cmdToken, index int, valueOptions, riskyOptions map[string]bool) (int, bool) {
	risky := false
	for index < len(tokens) {
		text := tokens[index].Text
		if text == "--" {
			return index + 1, risky
		}
		if text == "-" || !strings.HasPrefix(text, "-") {
			return index, risky
		}
		name := text
		hasAttachedValue := false
		if equals := strings.Index(name, "="); equals >= 0 {
			name = name[:equals]
			hasAttachedValue = true
		} else if strings.HasPrefix(name, "-") && !strings.HasPrefix(name, "--") && len(name) > 2 {
			name = name[:2]
			hasAttachedValue = true
		}
		if riskyOptions[name] {
			risky = true
		}
		index++
		if valueOptions[name] && !hasAttachedValue && index < len(tokens) {
			index++
		}
	}
	return index, risky
}

func isEnvironmentAssignment(text string) bool {
	equals := strings.IndexByte(text, '=')
	if equals <= 0 {
		return false
	}
	for i, r := range text[:equals] {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || r == '_' || (i > 0 && r >= '0' && r <= '9') {
			continue
		}
		return false
	}
	return true
}

// nestedShellScript extracts the script text passed to a shell's -c option
// together with its byte offset in the original request, so findings inside the
// nested script still anchor to real spans.
type nestedScript struct {
	Text   string
	Offset int
}

func nestedShellScript(tokens []cmdToken) (nestedScript, bool) {
	for i := 1; i < len(tokens)-1; i++ {
		text := tokens[i].Text
		if text == "--" {
			break
		}
		if !strings.HasPrefix(text, "-") {
			break
		}
		// Long options such as --norc contain 'c' but do not take a script.
		if strings.HasPrefix(text, "--") || !strings.Contains(strings.TrimLeft(text, "-"), "c") {
			continue
		}
		payload := tokens[i+1]
		offset := payload.Start
		// Only a plainly quoted or bare payload can be mapped back to exact
		// offsets. When the raw form was rewritten by quote stripping, keep the
		// text (tier still matters) but drop offset precision.
		if len(payload.Raw) == len(payload.Text)+2 && (strings.HasPrefix(payload.Raw, "'") || strings.HasPrefix(payload.Raw, `"`)) {
			offset++
		} else if payload.Raw != payload.Text {
			offset = -1
		}
		return nestedScript{Text: payload.Text, Offset: offset}, true
	}
	return nestedScript{}, false
}

var interpreterNames = map[string]bool{
	"sh": true, "bash": true, "dash": true, "zsh": true, "ksh": true, "fish": true,
	"python": true, "python2": true, "python3": true, "perl": true, "ruby": true,
	"node": true, "php": true, "lua": true, "tclsh": true,
}

// pipeIntoInterpreter reports the interpreter a pipeline feeds, if any. Text
// arriving on an interpreter's stdin is arbitrary code this classifier cannot
// inspect.
func pipeIntoInterpreter(command string) string {
	ranges := shellSegmentRanges(command)
	if len(ranges) < 2 {
		return ""
	}
	for i := 1; i < len(ranges); i++ {
		// Only a `|` separator feeds stdin; `;` and `&&` do not.
		sep := ranges[i][0] - 1
		if sep < 0 || sep >= len(command) || command[sep] != '|' {
			continue
		}
		tokens := tokenizeCommand(command[ranges[i][0]:ranges[i][1]])
		if len(tokens) == 0 {
			continue
		}
		index, _, _ := skipPrivilegeWrappers(tokens)
		if index >= len(tokens) {
			continue
		}
		name := shellCommandName(tokens[index].Text)
		if interpreterNames[name] {
			// An interpreter with an explicit script file argument is not being
			// fed its program by the pipe.
			if name != "sh" && name != "bash" && name != "dash" && name != "zsh" && name != "ksh" {
				continue
			}
			return name
		}
	}
	return ""
}

// opaqueVerbs cannot be analysed from their command line alone: they decode,
// evaluate, or hand off to another program chosen at runtime.
var opaqueVerbs = map[string]string{
	"eval": "evaluates text as code", "base64": "decodes opaque data",
	"xxd": "decodes opaque data", "uudecode": "decodes opaque data",
	"xargs": "builds a command line at runtime", "awk": "can execute arbitrary programs",
	"perl": "can execute arbitrary programs", "python": "can execute arbitrary programs",
	"python2": "can execute arbitrary programs", "python3": "can execute arbitrary programs",
	"ruby": "can execute arbitrary programs", "node": "can execute arbitrary programs",
	"php": "can execute arbitrary programs", "watch": "repeats another command",
	"timeout": "wraps another command", "screen": "detaches another command",
	"tmux": "detaches another command", "at": "defers another command",
	"batch": "defers another command", "source": "runs another script", ".": "runs another script",
}

// tierAuditFields renders an assessment for the structured log.
func tierAuditFields(assessment riskAssessment) map[string]any {
	categories := make([]string, 0, len(assessment.Findings))
	seen := map[riskCategory]bool{}
	for _, finding := range assessment.Findings {
		if seen[finding.Category] {
			continue
		}
		seen[finding.Category] = true
		categories = append(categories, string(finding.Category))
	}
	fields := map[string]any{
		"tier":           assessment.Tier.String(),
		"tierLabel":      assessment.Tier.Label(),
		"riskCategories": strings.Join(categories, ","),
	}
	if finding, ok := assessment.topFinding(); ok {
		fields["riskReason"] = finding.Reason
		if finding.Target != "" {
			fields["riskTarget"] = finding.Target
		}
	}
	return fields
}

// describeTier is a compact one-line summary used in dialog text.
func describeTier(assessment riskAssessment) string {
	finding, ok := assessment.topFinding()
	if !ok {
		return assessment.Tier.String()
	}
	if finding.Target == "" {
		return fmt.Sprintf("%s (%s): %s", assessment.Tier, assessment.Tier.Label(), finding.Reason)
	}
	return fmt.Sprintf("%s (%s): %s — %s", assessment.Tier, assessment.Tier.Label(), finding.Reason, finding.Target)
}
