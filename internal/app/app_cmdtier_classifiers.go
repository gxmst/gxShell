package app

import (
	"strings"
)

// classifyVerb applies the per-behaviour rules. Verbs are grouped by what they
// do rather than by how dangerous their name sounds; the tier almost always
// comes from the target, which is why every branch inspects operands.
func classifyVerb(c *segmentCtx) {
	if reason, ok := opaqueVerbs[c.verb]; ok {
		c.add(tierBounded, riskUndecidable, "opaque command: "+reason, c.verb, nil)
		return
	}
	if handler, ok := verbHandlers[c.verb]; ok {
		handler(c)
		return
	}
	if _, ok := readOnlyCommands[c.verb]; ok {
		c.add(tierObserve, riskObserve, "read-only observation", c.verb, nil)
		return
	}
	if tier, category, reason, ok := simpleVerbTier(c.verb); ok {
		target := c.verb
		var targetToken *cmdToken
		// Storage-destruction verbs act on their final operand. Preserve that
		// target so the approval explanation names what will be destroyed.
		if tier == tierCritical && category == riskIrreversible {
			operands := c.operands()
			if len(operands) > 0 {
				operand := operands[len(operands)-1]
				target = operand.Text
				targetToken = &operand
			}
		}
		c.add(tier, category, reason, target, targetToken)
		return
	}
	// Unknown program, or a path-qualified executable whose behaviour is not
	// knowable from its name. Floored at T2 by rule 1.
	target := c.verb
	reason := "unrecognised command"
	if strings.Contains(c.verbToken.Text, "/") {
		reason = "runs an executable by path"
	}
	c.add(tierBounded, riskUndecidable, reason, target, nil)
}

// simpleVerbTier covers verbs whose tier does not depend on their operands.
func simpleVerbTier(verb string) (commandTier, riskCategory, string, bool) {
	if tier, ok := irreversibleVerbs[verb]; ok {
		return tierCritical, riskIrreversible, tier, true
	}
	// Filesystem builders are almost always spelled with the type as a suffix
	// (mkfs.ext4, mkfs.xfs, mkfs.vfat). Matching only the bare `mkfs` would
	// leave every real-world invocation to the undecidable fallback at T2.
	if strings.HasPrefix(verb, "mkfs.") || strings.HasPrefix(verb, "mkfs-") {
		return tierCritical, riskIrreversible, "formats a filesystem", true
	}
	if reason, ok := selfLockVerbs[verb]; ok {
		return tierCritical, riskSelfLock, reason, true
	}
	if reason, ok := boundedVerbs[verb]; ok {
		return tierBounded, riskDestructive, reason, true
	}
	if reason, ok := recoverableVerbs[verb]; ok {
		return tierRecoverable, riskWrite, reason, true
	}
	return 0, "", "", false
}

// irreversibleVerbs destroy storage or cloud resources outright (T3-a).
var irreversibleVerbs = map[string]string{
	"mkfs":       "formats a filesystem",
	"mke2fs":     "formats a filesystem",
	"mkswap":     "reformats a swap device",
	"wipefs":     "erases filesystem signatures",
	"shred":      "overwrites data irrecoverably",
	"blkdiscard": "discards all blocks on a device",
	"fdisk":      "rewrites a partition table",
	"sfdisk":     "rewrites a partition table",
	"cfdisk":     "rewrites a partition table",
	"parted":     "rewrites a partition table",
	"sgdisk":     "rewrites a partition table",
	"gdisk":      "rewrites a partition table",
	"pvremove":   "removes an LVM physical volume",
	"vgremove":   "removes an LVM volume group",
	"lvremove":   "removes an LVM logical volume",
}

// selfLockVerbs can cost access to the machine itself (T3-b).
var selfLockVerbs = map[string]string{
	"shutdown": "powers the machine down",
	"poweroff": "powers the machine down",
	"halt":     "halts the machine",
	"reboot":   "reboots the machine",
	"userdel":  "deletes a user account",
	"groupdel": "deletes a group",
	"visudo":   "edits the sudoers policy",
	"ifdown":   "takes a network interface down",
}

// boundedVerbs destroy or disrupt something with a clear blast radius (T2).
var boundedVerbs = map[string]string{
	"kill": "signals a process", "pkill": "signals processes by name",
	"killall": "signals processes by name", "truncate": "truncates a file",
	"chattr": "changes file attributes", "setfacl": "changes access control lists",
	"usermod": "changes a user account", "groupmod": "changes a group",
	"useradd": "creates a user account", "adduser": "creates a user account",
	"groupadd": "creates a group",
	"swapoff":  "disables swap", "umount": "unmounts a filesystem",
	"mount": "mounts a filesystem", "modprobe": "loads a kernel module",
	"sysctl": "changes kernel parameters", "insmod": "loads a kernel module",
	"rmmod": "unloads a kernel module",
	"ufw":   "changes firewall rules", "firewall-cmd": "changes firewall rules",
	"nc": "opens a raw network connection", "ncat": "opens a raw network connection",
	"socat": "relays a network connection", "ssh": "connects onward to another host",
	"telnet": "opens a raw network connection",
}

// recoverableVerbs make a scoped local change whose target still decides the
// final tier (T1 when their operands satisfy the T1 conditions).
var recoverableVerbs = map[string]string{
	"cd":   "changes the working directory for this command",
	"make": "runs a build", "cmake": "configures a build",
	"cargo": "runs a Rust build", "go": "runs a Go build",
	"mvn": "runs a Maven build", "gradle": "runs a Gradle build",
	"dotnet": "runs a .NET build", "pytest": "runs tests",
	"tox": "runs tests", "composer": "manages PHP dependencies",
	"bundle": "manages Ruby dependencies", "supervisorctl": "controls a supervised service",
}

var verbHandlers = map[string]func(*segmentCtx){
	"truncate":     classifyTruncate,
	"ufw":          classifyCriticalFirewall,
	"firewall-cmd": classifyCriticalFirewall,
	"kill":         classifyCriticalSignal,
	"pkill":        classifyCriticalSignal,
	"killall":      classifyCriticalSignal,
	"usermod":      classifyUserModification,
	"cryptsetup":   classifyCryptsetup,
	"rm":           classifyRemove,
	"rmdir":        classifyRemove,
	"dd":           classifyDD,
	"cp":           classifyCopyMove,
	"mv":           classifyCopyMove,
	"tee":          classifyWriteTarget,
	"mkdir":        classifyFilesystemWrite,
	"touch":        classifyFilesystemWrite,
	"ln":           classifyFilesystemWrite,
	"install":      classifyFilesystemWrite,
	"gzip":         classifyFilesystemWrite,
	"gunzip":       classifyFilesystemWrite,
	"bzip2":        classifyFilesystemWrite,
	"xz":           classifyFilesystemWrite,
	"unxz":         classifyFilesystemWrite,
	"zip":          classifyArchiveTool,
	"unzip":        classifyArchiveTool,
	"patch":        classifyOpaqueFileProgram,
	"curl":         classifyNetworkTransfer,
	"wget":         classifyNetworkTransfer,
	"rsync":        classifyNetworkTransfer,
	"scp":          classifyNetworkTransfer,
	"sftp":         classifyNetworkTransfer,
	"journalctl":   classifyJournalctl,
	"sed":          classifySed,
	"chmod":        classifyPermission,
	"chown":        classifyPermission,
	"chgrp":        classifyPermission,
	"git":          classifyGit,
	"systemctl":    classifySystemctl,
	"service":      classifySystemctl,
	"docker":       classifyDocker,
	"podman":       classifyDocker,
	"apt":          classifyPackage,
	"apt-get":      classifyPackage,
	"dnf":          classifyPackage,
	"yum":          classifyPackage,
	"pacman":       classifyPackage,
	"zypper":       classifyPackage,
	"pip":          classifyPackage,
	"pip3":         classifyPackage,
	"npm":          classifyPackage,
	"pnpm":         classifyPackage,
	"yarn":         classifyPackage,
	"iptables":     classifyFirewall,
	"ip6tables":    classifyFirewall,
	"nft":          classifyNft,
	"find":         classifyFind,
	"tar":          classifyTar,
	"mysql":        classifyDatabase,
	"psql":         classifyDatabase,
	"mongosh":      classifyDatabase,
	"redis-cli":    classifyDatabase,
	"sqlite3":      classifyDatabase,
	"kubectl":      classifyKubectl,
	"terraform":    classifyTerraform,
	"aws":          classifyAWS,
	"ip":           classifyIP,
	"ifconfig":     classifyIP,
	"init":         classifyInit,
	"telinit":      classifyInit,
	"crontab":      classifyCrontab,
	"zpool":        classifyStoragePool,
	"zfs":          classifyStoragePool,
	"mdadm":        classifyStoragePool,
	"passwd":       classifyPasswd,
}

// classifyFilesystemWrite handles ordinary filesystem tools whose risk comes
// from their target, not their name. It deliberately inspects every operand:
// some tools accept several destinations, and missing one system path here
// would incorrectly put the whole request in the unattended T1 lane.
func classifyFilesystemWrite(c *segmentCtx) {
	operands := c.operands()
	if len(operands) == 0 {
		c.add(tierBounded, riskUndecidable, "filesystem operation has no explicit target", c.verb, nil)
		return
	}
	// ln/install use the final operand as the write destination. Compression
	// tools rewrite each operand in place, while mkdir/touch create each one.
	targets := operands
	if c.verb == "ln" || c.verb == "install" {
		if target, ok := commandOptionValue(c.args, "-t", "--target-directory"); ok {
			targets = []cmdToken{target}
		} else {
			targets = operands[len(operands)-1:]
		}
	}
	for i := range targets {
		token := targets[i]
		verdict := classifyTargetPath(token.Text)
		switch verdict.Class {
		case pathUnresolvable:
			c.add(tierBounded, riskUndecidable, "write target cannot be resolved", verdict.Display, &token)
		case pathFilesystemRoot, pathBlockDevice:
			c.add(tierCritical, riskIrreversible, "writes to a storage-critical target", verdict.Display, &token)
		case pathSystemConfig:
			c.add(tierCritical, riskSelfLock, "writes into a system path", verdict.Display, &token)
		case pathCredentialStore, pathSSHDir:
			c.add(tierCritical, riskSelfLock, "writes credentials or SSH configuration", verdict.Display, &token)
		case pathBootPersistence:
			c.add(tierBounded, riskPersistence, "writes a path that runs on boot or login", verdict.Display, &token)
		default:
			c.add(tierRecoverable, riskWrite, "writes a filesystem path", verdict.Display, &token)
		}
	}
}

func classifyArchiveTool(c *segmentCtx) {
	c.add(tierBounded, riskUndecidable, "archive contents can choose or replace filesystem paths", c.joinedArgs(), nil)
}

func classifyOpaqueFileProgram(c *segmentCtx) {
	c.add(tierBounded, riskUndecidable, "input data chooses which files are modified", c.joinedArgs(), nil)
}

// Network copy tools can both read and mutate a peer and may move local data
// off-host. Their command lines are too expressive to prove local/recoverable,
// so they never enter unattended T1.
func classifyNetworkTransfer(c *segmentCtx) {
	c.add(tierBounded, riskUndecidable, "network transfer can move data or change a remote target", c.joinedArgs(), nil)
}

func classifyJournalctl(c *segmentCtx) {
	if c.hasFlag("--vacuum-size", "--vacuum-time", "--vacuum-files", "--rotate", "--flush", "--sync", "--relinquish-var") {
		c.add(tierBounded, riskDestructive, "changes or removes journal data", c.joinedArgs(), nil)
		return
	}
	c.add(tierObserve, riskObserve, "reads the system journal", c.joinedArgs(), nil)
}

// classifyCrontab separates listing scheduled jobs from replacing or erasing
// them. `crontab -l` is pure observation, and treating it as a change was
// exactly the kind of verb-name blanket rule this policy exists to remove.
func classifyCrontab(c *segmentCtx) {
	flags := c.flagSet()
	args := c.joinedArgs()
	switch {
	case flags["-r"]:
		// Removing a crontab has no undo and no confirmation of its own.
		c.add(tierCritical, riskIrreversible, "erases the crontab", args, nil)
	case flags["-l"]:
		c.add(tierObserve, riskObserve, "lists scheduled jobs", args, nil)
	case flags["-e"]:
		c.add(tierBounded, riskPersistence, "edits scheduled jobs interactively", args, nil)
	default:
		// Installing a file as the crontab replaces whatever was there and makes
		// code run later, which is persistence rather than an ordinary write.
		c.add(tierBounded, riskPersistence, "replaces scheduled jobs", args, nil)
	}
}

// storagePoolReadSubcommands only report state.
var storagePoolReadSubcommands = map[string]bool{
	"status": true, "list": true, "get": true, "history": true, "iostat": true,
	"events": true, "version": true, "--detail": true, "--examine": true,
	"--query": true, "--detail-platform": true,
}

// storagePoolDestructiveSubcommands discard data or redundancy.
var storagePoolDestructiveSubcommands = map[string]bool{
	"destroy": true, "labelclear": true, "--zero-superblock": true, "--fail": true,
	"--remove": true, "--stop": true, "split": true, "rollback": true,
}

// classifyStoragePool scores zpool/zfs/mdadm by subcommand. Reporting pool state
// is observation; destroying a pool or zeroing a RAID superblock is not
// recoverable from the host.
func classifyStoragePool(c *segmentCtx) {
	args := c.joinedArgs()
	sub := c.subcommand()
	flags := c.flagSet()
	for candidate := range storagePoolDestructiveSubcommands {
		if sub == candidate || flags[candidate] {
			c.add(tierCritical, riskIrreversible, "destroys a storage pool or array member", args, nil)
			return
		}
	}
	if storagePoolReadSubcommands[sub] {
		c.add(tierObserve, riskObserve, "reports storage pool state", args, nil)
		return
	}
	for candidate := range storagePoolReadSubcommands {
		if flags[candidate] {
			c.add(tierObserve, riskObserve, "reports storage pool state", args, nil)
			return
		}
	}
	if sub == "" {
		c.add(tierObserve, riskObserve, "reports storage pool state", args, nil)
		return
	}
	c.add(tierBounded, riskUndecidable, "changes a storage pool", args, nil)
}

// classifyPasswd distinguishes changing your own password from changing root's
// or locking an account, which are ways to lose administrative access.
func classifyPasswd(c *segmentCtx) {
	args := c.joinedArgs()
	flags := c.flagSet()
	if flags["-l"] || flags["--lock"] || flags["-d"] || flags["--delete"] || flags["-e"] || flags["--expire"] {
		c.add(tierCritical, riskSelfLock, "locks, clears or expires an account password", args, nil)
		return
	}
	for _, operand := range c.operands() {
		if strings.EqualFold(operand.Text, "root") {
			c.add(tierCritical, riskSelfLock, "changes the root password", operand.Text, &operand)
			return
		}
	}
	if flags["-S"] || flags["--status"] {
		c.add(tierObserve, riskObserve, "reports password status", args, nil)
		return
	}
	c.add(tierBounded, riskDestructive, "changes a password", args, nil)
}

// classifyRemove reuses the existing critical-target analysis but reports it as
// a tier instead of an unconditional block, so a legitimate removal under a
// system path can still be authorized with an explicit confirmation rather than
// forcing the operator out of the tool.
func classifyRemove(c *segmentCtx) {
	operands := c.operands()
	forced := c.hasFlag("-f", "--force") || c.hasFlag("-r", "-R", "--recursive")
	if len(operands) == 0 {
		if forced {
			c.add(tierBounded, riskUndecidable, "forced removal has no explicit target", "", nil)
		}
		return
	}
	for i := range operands {
		token := operands[i]
		verdict := classifyTargetPath(token.Text)
		switch {
		case verdict.Class == pathUnresolvable:
			c.add(tierBounded, riskUndecidable, "removal target cannot be resolved", verdict.Display, &token)
		case verdict.Class == pathFilesystemRoot:
			c.add(tierCritical, riskIrreversible, "removal targets the filesystem root", verdict.Display, &token)
		case verdict.Class == pathCredentialStore, verdict.Class == pathSSHDir:
			c.add(tierCritical, riskSelfLock, "removal targets credentials or SSH keys", verdict.Display, &token)
		case verdict.Class == pathHomeRoot:
			c.add(tierCritical, riskIrreversible, "removal targets a home directory", verdict.Display, &token)
		case verdict.Class == pathSystemConfig, verdict.Class == pathServicePayload:
			c.add(tierCritical, riskIrreversible, "removal targets a system path", verdict.Display, &token)
		case verdict.Class == pathBootPersistence:
			c.add(tierCritical, riskSelfLock, "removal targets boot or login configuration", verdict.Display, &token)
		case verdict.Class == pathArtifact:
			// The one deliberate T1 removal: a rebuildable build artifact inside
			// the working tree. Regenerating it is a build away, which is what
			// makes it recoverable in the sense T1 requires.
			c.add(tierRecoverable, riskWrite, "removes rebuildable build output", verdict.Display, &token)
		case verdict.Class == pathTemp:
			c.add(tierRecoverable, riskWrite, "removes a temporary path", verdict.Display, &token)
		default:
			c.add(tierBounded, riskDestructive, "deletes files", verdict.Display, &token)
		}
	}
}

func classifyDD(c *segmentCtx) {
	output := ""
	var outputToken *cmdToken
	for i := range c.args {
		if strings.HasPrefix(c.args[i].Text, "of=") {
			output = strings.TrimPrefix(c.args[i].Text, "of=")
			outputToken = &c.args[i]
		}
	}
	if output == "" {
		c.add(tierRecoverable, riskObserve, "reads data with dd", "", nil)
		return
	}
	verdict := classifyTargetPath(output)
	switch verdict.Class {
	case pathBlockDevice:
		c.add(tierCritical, riskIrreversible, "writes raw data to a block device", verdict.Display, outputToken)
	case pathUnresolvable:
		c.add(tierBounded, riskUndecidable, "dd output target cannot be resolved", verdict.Display, outputToken)
	case pathSystemConfig:
		c.add(tierCritical, riskSelfLock, "writes raw data into a system path", verdict.Display, outputToken)
	case pathTemp, pathArtifact:
		c.add(tierRecoverable, riskWrite, "writes a file with dd", verdict.Display, outputToken)
	default:
		c.add(tierBounded, riskDestructive, "overwrites a file with dd", verdict.Display, outputToken)
	}
}

// classifyCopyMove scores the destination, and for mv also the source, which is
// removed by the operation.
func classifyCopyMove(c *segmentCtx) {
	operands := c.operands()
	if len(operands) < 2 {
		if len(operands) == 1 {
			c.add(tierBounded, riskUndecidable, "copy or move has no explicit destination", operands[0].Text, &operands[0])
		}
		return
	}
	destination := operands[len(operands)-1]
	if target, ok := commandOptionValue(c.args, "-t", "--target-directory"); ok {
		destination = target
	}
	verdict := classifyTargetPath(destination.Text)
	forced := c.hasFlag("-f", "--force")
	switch verdict.Class {
	case pathUnresolvable:
		c.add(tierBounded, riskUndecidable, "destination cannot be resolved", verdict.Display, &destination)
	case pathBlockDevice:
		c.add(tierCritical, riskIrreversible, "writes over a block device", verdict.Display, &destination)
	case pathSystemConfig:
		c.add(tierCritical, riskSelfLock, "writes into a system path", verdict.Display, &destination)
	case pathBootPersistence:
		c.add(tierBounded, riskPersistence, "writes a path that runs on boot or login", verdict.Display, &destination)
	case pathCredentialStore, pathSSHDir:
		c.add(tierCritical, riskSelfLock, "writes over credentials or SSH keys", verdict.Display, &destination)
	default:
		if forced {
			c.add(tierBounded, riskDestructive, "replaces an existing destination", verdict.Display, &destination)
		} else {
			c.add(tierRecoverable, riskWrite, "writes a file", verdict.Display, &destination)
		}
	}
	if c.verb == "mv" {
		for i := 0; i < len(operands)-1; i++ {
			source := operands[i]
			sourceVerdict := classifyTargetPath(source.Text)
			switch sourceVerdict.Class {
			case pathSystemConfig, pathServicePayload:
				c.add(tierCritical, riskSelfLock, "moves a system path away", sourceVerdict.Display, &source)
			case pathCredentialStore, pathSSHDir:
				c.add(tierCritical, riskSelfLock, "moves credentials or SSH keys away", sourceVerdict.Display, &source)
			case pathBootPersistence:
				c.add(tierBounded, riskPersistence, "moves boot or login configuration away", sourceVerdict.Display, &source)
			}
		}
	}
}

// commandOptionValue extracts a path-valued option in either `-t DIR`,
// `-tDIR`, `--target-directory DIR`, or `--target-directory=DIR` form. Tools
// such as cp, mv, ln, and install otherwise make the final positional operand
// look like the destination even though the option redirects writes elsewhere.
func commandOptionValue(args []cmdToken, short, long string) (cmdToken, bool) {
	for i := range args {
		text := args[i].Text
		if text == short || text == long {
			if i+1 < len(args) {
				return args[i+1], true
			}
			return cmdToken{}, false
		}
		if strings.HasPrefix(text, long+"=") {
			token := args[i]
			token.Text = strings.TrimPrefix(text, long+"=")
			return token, token.Text != ""
		}
		if strings.HasPrefix(text, short) && len(text) > len(short) && !strings.HasPrefix(text, "--") {
			token := args[i]
			token.Text = strings.TrimPrefix(text, short)
			return token, token.Text != ""
		}
	}
	return cmdToken{}, false
}

// classifyWriteTarget covers verbs whose operands are all write destinations.
func classifyWriteTarget(c *segmentCtx) {
	operands := c.operands()
	appendOnly := c.hasFlag("-a", "--append")
	if len(operands) == 0 {
		c.add(tierRecoverable, riskWrite, "writes to standard output", "", nil)
		return
	}
	for i := range operands {
		token := operands[i]
		verdict := classifyTargetPath(token.Text)
		switch verdict.Class {
		case pathUnresolvable:
			c.add(tierBounded, riskUndecidable, "write target cannot be resolved", verdict.Display, &token)
		case pathSystemConfig:
			c.add(tierCritical, riskSelfLock, "writes into a system path", verdict.Display, &token)
		case pathBlockDevice:
			c.add(tierCritical, riskIrreversible, "writes to a block device", verdict.Display, &token)
		case pathCredentialStore, pathSSHDir:
			c.add(tierCritical, riskSelfLock, "writes over credentials or SSH keys", verdict.Display, &token)
		case pathBootPersistence:
			c.add(tierBounded, riskPersistence, "writes a path that runs on boot or login", verdict.Display, &token)
		default:
			if appendOnly || verdict.Class == pathTemp || verdict.Class == pathArtifact {
				c.add(tierRecoverable, riskWrite, "writes a file", verdict.Display, &token)
			} else {
				c.add(tierBounded, riskDestructive, "overwrites a file", verdict.Display, &token)
			}
		}
	}
}

// classifySed distinguishes a read-only stream edit from an in-place rewrite.
// An in-place edit of a working-tree file is the single most common AI action,
// and is genuinely scoped and recoverable; the same edit against /etc is not.
func classifySed(c *segmentCtx) {
	// flagSet, not a prefix test: GNU sed accepts bundled short options, so the
	// in-place flag usually arrives as part of a group. `-Ei` is `-E -i`, and
	// testing for the literal prefix "-i" missed it — which scored
	// `sed -Ei 's/^#PermitRootLogin.*/PermitRootLogin yes/' /etc/ssh/sshd_config`
	// as a read-only text transform, i.e. T0, and it ran with no approval at
	// all. `-i.bak`, `-ni` and `-ri` were missed the same way.
	flags := c.flagSet()
	inPlace := flags["-i"] || flags["--in-place"]
	if !inPlace {
		c.add(tierObserve, riskObserve, "reads and transforms text", "", nil)
		return
	}
	operands := c.operands()
	if len(operands) < 2 {
		c.add(tierBounded, riskUndecidable, "in-place edit has no explicit file", "", nil)
		return
	}
	for i := 1; i < len(operands); i++ {
		token := operands[i]
		verdict := classifyTargetPath(token.Text)
		switch verdict.Class {
		case pathUnresolvable:
			c.add(tierBounded, riskUndecidable, "in-place edit target cannot be resolved", verdict.Display, &token)
		case pathSystemConfig:
			c.add(tierCritical, riskSelfLock, "edits a system configuration file in place", verdict.Display, &token)
		case pathBootPersistence:
			c.add(tierBounded, riskPersistence, "edits boot or login configuration in place", verdict.Display, &token)
		case pathCredentialStore, pathSSHDir:
			c.add(tierCritical, riskSelfLock, "edits credentials or SSH keys in place", verdict.Display, &token)
		default:
			c.add(tierRecoverable, riskWrite, "edits a file in place", verdict.Display, &token)
		}
	}
}

func classifyPermission(c *segmentCtx) {
	recursive := c.hasFlag("-R", "-r", "--recursive")
	operands := c.operands()
	if len(operands) == 0 {
		c.add(tierBounded, riskUndecidable, "permission change has no explicit target", "", nil)
		return
	}
	mode := operands[0].Text
	targets := operands[1:]
	if len(targets) == 0 {
		c.add(tierBounded, riskUndecidable, "permission change has no explicit target", mode, &operands[0])
		return
	}
	worldWritable := c.verb == "chmod" && strings.Contains(mode, "777")
	for i := range targets {
		token := targets[i]
		verdict := classifyTargetPath(token.Text)
		switch {
		case verdict.Class == pathUnresolvable:
			c.add(tierBounded, riskUndecidable, "permission target cannot be resolved", verdict.Display, &token)
		case verdict.Class == pathFilesystemRoot:
			c.add(tierCritical, riskSelfLock, "changes permissions on the filesystem root", verdict.Display, &token)
		case verdict.Class == pathSystemConfig && recursive:
			c.add(tierCritical, riskSelfLock, "recursively changes permissions on a system path", verdict.Display, &token)
		case verdict.Class == pathSystemConfig:
			c.add(tierCritical, riskSelfLock, "changes permissions on a system path", verdict.Display, &token)
		case verdict.Class == pathSSHDir, verdict.Class == pathCredentialStore:
			c.add(tierCritical, riskSelfLock, "changes permissions on credentials or SSH keys", verdict.Display, &token)
		case worldWritable:
			c.add(tierBounded, riskExposure, "makes a path world-writable", verdict.Display, &token)
		case recursive:
			c.add(tierBounded, riskDestructive, "recursively changes permissions", verdict.Display, &token)
		default:
			c.add(tierRecoverable, riskWrite, "changes permissions on one path", verdict.Display, &token)
		}
	}
}

// gitLocalSubcommands only touch the local repository.
var gitLocalSubcommands = map[string]bool{
	"clone": true, "fetch": true, "pull": true, "checkout": true, "switch": true,
	"add": true, "commit": true, "stash": true, "merge": true, "rebase": true,
	"restore": true, "status": true, "log": true, "diff": true, "show": true,
	"branch": true, "tag": true, "remote": true, "config": true, "init": true,
	"apply": true, "cherry-pick": true, "revert": true, "submodule": true, "worktree": true,
}

var gitProtectedRefs = map[string]bool{
	"main": true, "master": true, "release": true, "production": true, "prod": true, "stable": true,
}

// classifyGit separates local history rewriting from anything that changes a
// remote. A push publishes state other people can already have fetched, so it
// is scored on the external-visibility axis rather than the reversibility one.
func classifyGit(c *segmentCtx) {
	sub := gitSubcommand(c.args)
	flags := c.flagSet()
	args := c.joinedArgs()
	switch sub {
	case "status", "log", "diff", "show":
		c.add(tierObserve, riskObserve, "reads local repository state", args, nil)
	case "push":
		if flags["--delete"] || flags["-d"] {
			c.add(tierCritical, riskExternal, "deletes a branch or tag on the remote", gitPushTarget(c), nil)
			return
		}
		if flags["--force"] || flags["-f"] || flags["--force-with-lease"] || flags["--mirror"] {
			c.add(tierCritical, riskExternal, "force-pushes and can overwrite remote history", gitPushTarget(c), nil)
			return
		}
		if reason, target := dangerousGitPushRefspec(c); target != "" {
			c.add(tierCritical, riskExternal, reason, target, nil)
			return
		}
		if ref := gitProtectedRefIn(c); ref != "" {
			c.add(tierCritical, riskExternal, "pushes to a protected branch", ref, nil)
			return
		}
		c.add(tierBounded, riskExternal, "publishes commits to a remote", gitPushTarget(c), nil)
	case "reset":
		if flags["--hard"] {
			c.add(tierBounded, riskDestructive, "discards local changes", "git reset --hard", nil)
			return
		}
		c.add(tierRecoverable, riskWrite, "moves the branch pointer", "git reset", nil)
	case "clean":
		if flags["-f"] || flags["--force"] {
			c.add(tierBounded, riskDestructive, "deletes untracked files", "git clean", nil)
			return
		}
		c.add(tierObserve, riskObserve, "lists files that would be removed", "git clean", nil)
	case "branch":
		if flags["-D"] || flags["-d"] || flags["--delete"] {
			c.add(tierBounded, riskDestructive, "deletes a local branch", args, nil)
			return
		}
		c.add(tierRecoverable, riskWrite, "changes local branches", args, nil)
	case "filter-branch", "filter-repo":
		c.add(tierBounded, riskDestructive, "rewrites local history", "git "+sub, nil)
	case "":
		c.add(tierBounded, riskUndecidable, "git subcommand is missing", "", nil)
	default:
		if gitLocalSubcommands[sub] {
			c.add(tierRecoverable, riskWrite, "changes the local repository", "git "+sub, nil)
			return
		}
		c.add(tierBounded, riskUndecidable, "unrecognised git subcommand", "git "+sub, nil)
	}
}

func gitSubcommand(args []cmdToken) string {
	valueOptions := map[string]bool{
		"-C": true, "-c": true, "--git-dir": true, "--work-tree": true,
		"--namespace": true, "--super-prefix": true, "--config-env": true,
	}
	for i := 0; i < len(args); i++ {
		text := args[i].Text
		if text == "--" {
			if i+1 < len(args) {
				return strings.ToLower(args[i+1].Text)
			}
			return ""
		}
		if !strings.HasPrefix(text, "-") || text == "-" {
			return strings.ToLower(text)
		}
		name := text
		attached := false
		if equals := strings.IndexByte(name, '='); equals >= 0 {
			name = name[:equals]
			attached = true
		}
		if valueOptions[name] && !attached {
			i++
		}
	}
	return ""
}

// Git also expresses force pushes and deletes inside refspecs: `+src:dst`
// forces an update and `:dst` deletes the remote ref. Looking only for flags
// would incorrectly leave both forms at T2.
func dangerousGitPushRefspec(c *segmentCtx) (string, string) {
	operands := c.operands()
	for i, operand := range operands {
		if i == 0 || operand.Text == "push" { // subcommand, then remote name
			continue
		}
		if strings.HasPrefix(operand.Text, "+") {
			return "force-pushes and can overwrite remote history", operand.Text
		}
		if strings.HasPrefix(operand.Text, ":") && len(operand.Text) > 1 {
			return "deletes a branch or tag on the remote", operand.Text
		}
	}
	return "", ""
}

func gitPushTarget(c *segmentCtx) string {
	operands := c.operands()
	parts := make([]string, 0, 3)
	for _, operand := range operands {
		parts = append(parts, operand.Text)
	}
	return strings.Join(parts, " ")
}

func gitProtectedRefIn(c *segmentCtx) string {
	for _, operand := range c.operands() {
		text := operand.Text
		if text == "push" {
			continue
		}
		ref := text
		if idx := strings.LastIndex(ref, ":"); idx >= 0 {
			ref = ref[idx+1:]
		}
		ref = strings.TrimPrefix(ref, "refs/heads/")
		if gitProtectedRefs[strings.ToLower(ref)] {
			return text
		}
	}
	return ""
}

// criticalServicePattern matches the services whose loss costs remote access.
var criticalServiceNames = []string{"ssh", "sshd", "network", "networking", "systemd-networkd", "NetworkManager", "wg-quick", "tailscaled", "firewalld"}

func classifySystemctl(c *segmentCtx) {
	operands := c.operands()
	if len(operands) == 0 {
		c.add(tierObserve, riskObserve, "reports service state", "", nil)
		return
	}
	action := strings.ToLower(operands[0].Text)
	if c.verb == "service" && len(operands) >= 2 {
		// `service <name> <action>` has the operands the other way round.
		action = strings.ToLower(operands[len(operands)-1].Text)
	}
	unitTokens := operands[1:]
	if c.verb == "service" && len(operands) >= 1 {
		unitTokens = operands[:1]
	}
	units := make([]string, 0, len(unitTokens))
	for _, token := range unitTokens {
		units = append(units, token.Text)
	}
	unitText := strings.Join(units, " ")
	var unitToken *cmdToken
	if len(unitTokens) > 0 {
		unitToken = &unitTokens[0]
	}
	criticalUnit := ""
	for _, unit := range units {
		base := strings.ToLower(strings.TrimSuffix(unit, ".service"))
		for _, critical := range criticalServiceNames {
			if base == strings.ToLower(critical) {
				criticalUnit = unit
			}
		}
	}

	switch action {
	case "status", "list-units", "list-unit-files", "show", "cat", "is-active", "is-enabled", "get-default":
		c.add(tierObserve, riskObserve, "reports service state", unitText, unitToken)
	case "stop", "disable", "mask", "kill":
		if criticalUnit != "" {
			c.add(tierCritical, riskSelfLock, "stops a service that provides remote access", criticalUnit, unitToken)
			return
		}
		c.add(tierBounded, riskDestructive, "stops a service", unitText, unitToken)
	case "start", "restart", "reload", "try-restart", "reload-or-restart":
		if criticalUnit != "" {
			// Restarting sshd applies whatever is in the config file now, which
			// is how a bad edit becomes a lockout.
			c.add(tierCritical, riskSelfLock, "restarts the service that provides remote access", criticalUnit, unitToken)
			return
		}
		c.add(tierRecoverable, riskWrite, "starts or restarts a service", unitText, unitToken)
	case "enable":
		c.add(tierBounded, riskPersistence, "makes a service start on boot", unitText, unitToken)
	case "daemon-reload":
		c.add(tierRecoverable, riskWrite, "reloads unit definitions", "", nil)
	case "set-default", "isolate":
		c.add(tierCritical, riskSelfLock, "changes the boot target", unitText, unitToken)
	case "poweroff", "reboot", "halt":
		c.add(tierCritical, riskSelfLock, "powers the machine down or reboots it", action, unitToken)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised service action", action, unitToken)
	}
}

func classifyDocker(c *segmentCtx) {
	operands := c.operands()
	if len(operands) == 0 {
		c.add(tierObserve, riskObserve, "reports Docker state", "", nil)
		return
	}
	sub := strings.ToLower(operands[0].Text)
	rest := ""
	if len(operands) > 1 {
		rest = operands[1].Text
	}
	if sub == "compose" && len(operands) > 1 {
		sub = "compose " + strings.ToLower(operands[1].Text)
		if len(operands) > 2 {
			rest = operands[2].Text
		} else {
			rest = ""
		}
	}
	switch sub {
	case "ps", "images", "logs", "inspect", "top", "stats", "version", "info", "compose ps", "compose logs":
		if sub == "inspect" {
			c.add(tierCritical, riskCredential, "reads container environment and credentials", rest, nil)
			return
		}
		c.add(tierObserve, riskObserve, "reports Docker state", rest, nil)
	case "build", "pull", "tag", "compose build", "compose pull":
		c.add(tierRecoverable, riskWrite, "builds or fetches an image", rest, nil)
	case "run", "start", "restart", "exec", "compose up", "compose restart", "create":
		// The command inside `docker exec`/`run` is not analysed here; the
		// container boundary is not a security boundary for the host when the
		// caller can mount volumes, so this stays at T2.
		if sub == "exec" || sub == "run" {
			c.add(tierBounded, riskUndecidable, "runs a command inside a container", rest, nil)
			return
		}
		c.add(tierRecoverable, riskWrite, "starts containers", rest, nil)
	case "stop", "kill", "compose stop", "compose down", "pause":
		if sub == "compose down" && c.hasFlag("-v", "--volumes") {
			c.add(tierCritical, riskIrreversible, "removes Docker compose volumes", rest, nil)
			return
		}
		c.add(tierBounded, riskDestructive, "stops containers", rest, nil)
	case "rm", "rmi", "compose rm":
		c.add(tierBounded, riskDestructive, "removes containers or images", rest, nil)
	case "volume", "network":
		if rest == "rm" || rest == "prune" {
			c.add(tierCritical, riskIrreversible, "removes a Docker volume or network", sub+" "+rest, nil)
			return
		}
		c.add(tierRecoverable, riskWrite, "changes Docker volumes or networks", sub+" "+rest, nil)
	case "system", "prune", "compose prune":
		c.add(tierCritical, riskIrreversible, "prunes Docker data, including volumes", sub+" "+rest, nil)
	case "push", "compose push":
		c.add(tierCritical, riskExternal, "publishes an image to a registry", rest, nil)
	case "login", "logout":
		c.add(tierRecoverable, riskWrite, "changes registry credentials", rest, nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised Docker subcommand", sub, nil)
	}
}

var packageInstallSubcommands = map[string]bool{
	"install": true, "add": true, "update": true, "upgrade": true, "refresh": true,
	"ci": true, "i": true, "sync": true, "reinstall": true, "download": true, "fetch": true,
}

var packageRemoveSubcommands = map[string]bool{
	"remove": true, "purge": true, "autoremove": true, "uninstall": true,
	"erase": true, "rm": true, "prune": true,
}

// classifyPackage treats installing as recoverable (a package can be removed)
// and removing as bounded destruction (a removal can break a running service).
func classifyPackage(c *segmentCtx) {
	// pacman selects its operation with a bundled flag rather than a
	// subcommand, so the check has to happen before the empty-subcommand early
	// return. It used to sit after it, which made the branch unreachable for
	// exactly the invocations it was written for: `pacman -Syu` has no
	// subcommand, so a full system upgrade was scored as a read-only query.
	//
	// The old switch also tested flags["-Syu"] and friends, which flagSet can
	// never produce — it expands a bundle into single-rune flags, so `-Syu` is
	// -S, -y, -u.
	if c.verb == "pacman" {
		flags := c.flagSet()
		switch {
		// Remove first: `-Rns` also carries -n and -s, and the query flags
		// below would otherwise claim it.
		case flags["-R"], flags["--remove"]:
			c.add(tierBounded, riskDestructive, "removes packages", c.joinedArgs(), nil)
			return
		case flags["-D"], flags["--database"]:
			c.add(tierRecoverable, riskWrite, "changes package database metadata", c.joinedArgs(), nil)
			return
		case flags["-F"], flags["--files"]:
			c.add(tierRecoverable, riskWrite, "refreshes the package file database", c.joinedArgs(), nil)
			return
		// -s is --search and -i is --info for pacman, so they must be read
		// before -S claims `-Ss` and `-Si` as installs.
		case flags["-s"], flags["--search"], flags["-i"], flags["--info"]:
			c.add(tierObserve, riskObserve, "searches or reports package state", c.joinedArgs(), nil)
			return
		case flags["-S"], flags["--sync"], flags["-U"], flags["--upgrade"]:
			c.add(tierRecoverable, riskWrite, "installs or upgrades packages", c.joinedArgs(), nil)
			return
		}
	}
	sub := c.subcommand()
	if sub == "" {
		c.add(tierObserve, riskObserve, "reports package state", "", nil)
		return
	}
	switch {
	case packageRemoveSubcommands[sub]:
		c.add(tierBounded, riskDestructive, "removes packages", c.joinedArgs(), nil)
	case packageInstallSubcommands[sub]:
		c.add(tierRecoverable, riskWrite, "installs or updates packages", c.joinedArgs(), nil)
	case sub == "publish":
		c.add(tierCritical, riskPublish, "publishes a package to a public registry", c.joinedArgs(), nil)
	case sub == "run", sub == "exec", sub == "dlx", sub == "create":
		// A package script is arbitrary code chosen by the project, not by the
		// command line, so it cannot be scored from here.
		c.add(tierBounded, riskUndecidable, "runs a package script", c.joinedArgs(), nil)
	case sub == "list", sub == "show", sub == "search", sub == "info", sub == "outdated", sub == "audit":
		c.add(tierObserve, riskObserve, "reports package state", c.joinedArgs(), nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised package subcommand", sub, nil)
	}
}

func classifyFirewall(c *segmentCtx) {
	flags := c.flagSet()
	args := c.joinedArgs()
	switch {
	case flags["-F"], flags["--flush"]:
		c.add(tierCritical, riskSelfLock, "flushes firewall rules", args, nil)
	case flags["-P"]:
		if strings.Contains(strings.ToUpper(args), "DROP") || strings.Contains(strings.ToUpper(args), "REJECT") {
			c.add(tierCritical, riskSelfLock, "sets a default-deny firewall policy", args, nil)
			return
		}
		c.add(tierBounded, riskExposure, "changes a default firewall policy", args, nil)
	case flags["-X"]:
		c.add(tierCritical, riskSelfLock, "deletes firewall chains", args, nil)
	case flags["-A"], flags["-I"], flags["-D"], flags["-R"]:
		c.add(tierBounded, riskExposure, "changes firewall rules", args, nil)
	case flags["-L"], flags["-S"], flags["--list"]:
		c.add(tierObserve, riskObserve, "lists firewall rules", args, nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised firewall operation", args, nil)
	}
}

func classifyNft(c *segmentCtx) {
	args := c.joinedArgs()
	lower := strings.ToLower(args)
	sub := c.subcommand()
	switch {
	case sub == "list" || sub == "monitor":
		c.add(tierObserve, riskObserve, "lists firewall rules", args, nil)
	case sub == "flush" && strings.Contains(lower, "ruleset"):
		c.add(tierCritical, riskSelfLock, "flushes the complete firewall ruleset", args, nil)
	case sub == "add", sub == "insert", sub == "replace", sub == "delete", sub == "flush":
		c.add(tierBounded, riskExposure, "changes firewall rules", args, nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised nft operation", args, nil)
	}
}

func findSearchRoots(args []cmdToken) []cmdToken {
	roots := make([]cmdToken, 0, 2)
	for _, token := range args {
		text := token.Text
		if text == "--" {
			continue
		}
		if strings.HasPrefix(text, "-") || text == "!" || text == "(" {
			break
		}
		roots = append(roots, token)
	}
	return roots
}

func classifyFind(c *segmentCtx) {
	args := c.joinedArgs()
	lower := strings.ToLower(args)
	switch {
	case strings.Contains(lower, "-delete"):
		roots := findSearchRoots(c.args)
		if len(roots) == 0 {
			c.add(tierBounded, riskUndecidable, "find delete has no explicit search root", args, nil)
		}
		for i := range roots {
			root := roots[i]
			verdict := classifyTargetPath(root.Text)
			switch verdict.Class {
			case pathFilesystemRoot, pathHomeRoot, pathSystemConfig, pathServicePayload:
				c.add(tierCritical, riskIrreversible, "deletes matches across a critical search root", verdict.Display, &root)
			case pathCredentialStore, pathSSHDir, pathBootPersistence:
				c.add(tierCritical, riskSelfLock, "deletes matches from credentials or access configuration", verdict.Display, &root)
			case pathUnresolvable:
				c.add(tierBounded, riskUndecidable, "find delete search root cannot be resolved", verdict.Display, &root)
			default:
				if root.Text == "." {
					c.add(tierBounded, riskUndecidable, "find delete search root depends on the remote working directory", root.Text, &root)
				}
			}
		}
		c.add(tierBounded, riskDestructive, "deletes matching files", args, nil)
	case strings.Contains(lower, "-exec"), strings.Contains(lower, "-execdir"), strings.Contains(lower, "-ok"):
		c.add(tierBounded, riskUndecidable, "runs a command per matching file", args, nil)
	default:
		c.add(tierObserve, riskObserve, "searches the filesystem", args, nil)
	}
}

func classifyTar(c *segmentCtx) {
	flags := c.flagSet()
	args := c.joinedArgs()
	switch {
	case flags["-x"], flags["--extract"]:
		// Extraction writes paths chosen by the archive, not by the command
		// line, so the destination cannot be bounded statically.
		c.add(tierBounded, riskUndecidable, "extracts archive-chosen paths", args, nil)
	case flags["-c"], flags["--create"]:
		c.add(tierRecoverable, riskWrite, "creates an archive", args, nil)
	case flags["-t"], flags["--list"]:
		c.add(tierObserve, riskObserve, "lists archive contents", args, nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised tar operation", args, nil)
	}
}

var destructiveSQLPatterns = []struct {
	needle string
	reason string
}{
	{"drop database", "drops a database"},
	{"drop schema", "drops a schema"},
	{"drop table", "drops a table"},
	{"truncate", "truncates a table"},
	{"flushall", "erases the entire keyspace"},
	{"flushdb", "erases a keyspace"},
	{"delete from", "deletes rows"},
	{"drop user", "drops a database user"},
	{"drop index", "drops an index"},
}

func classifyDatabase(c *segmentCtx) {
	args := c.joinedArgs()
	lower := strings.ToLower(args)
	for _, pattern := range destructiveSQLPatterns {
		if strings.Contains(lower, pattern.needle) {
			c.add(tierCritical, riskIrreversible, "database statement "+pattern.reason, pattern.needle, nil)
			return
		}
	}
	if strings.Contains(args, "<") {
		c.add(tierBounded, riskUndecidable, "runs SQL from a file", args, nil)
		return
	}
	if c.hasFlag("-e", "--execute", "-c", "--command", "--eval") {
		c.add(tierBounded, riskUndecidable, "runs an inline database statement", args, nil)
		return
	}
	c.add(tierBounded, riskUndecidable, "opens a database session", args, nil)
}

func classifyKubectl(c *segmentCtx) {
	sub := c.subcommand()
	args := c.joinedArgs()
	lower := strings.ToLower(args)
	if sub == "get" || sub == "describe" {
		for _, token := range c.args {
			resource := strings.ToLower(token.Text)
			if resource == "secret" || resource == "secrets" || strings.HasPrefix(resource, "secret/") || strings.HasPrefix(resource, "secrets/") {
				c.add(tierCritical, riskCredential, "reads a Kubernetes credential store", args, nil)
				return
			}
		}
	}
	switch sub {
	case "get", "describe", "logs", "explain", "top", "version", "config", "api-resources":
		c.add(tierObserve, riskObserve, "reads cluster state", args, nil)
	case "delete":
		if c.hasFlag("--all", "--all-namespaces", "-A") {
			c.add(tierCritical, riskExternal, "deletes cluster resources across a broad scope", args, nil)
			return
		}
		if strings.Contains(lower, "namespace") || strings.Contains(lower, " ns ") || strings.Contains(lower, "pvc") || strings.Contains(lower, "persistentvolume") {
			c.add(tierCritical, riskIrreversible, "deletes a namespace or persistent volume", args, nil)
			return
		}
		c.add(tierBounded, riskDestructive, "deletes cluster resources", args, nil)
	case "apply", "create", "patch", "set", "scale", "rollout", "annotate", "label":
		c.add(tierBounded, riskExternal, "changes cluster state", args, nil)
	case "exec", "run", "port-forward", "proxy", "cp":
		c.add(tierBounded, riskUndecidable, "runs a command or opens a channel in the cluster", args, nil)
	case "drain", "cordon", "taint":
		c.add(tierBounded, riskDestructive, "evicts workloads from a node", args, nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised kubectl subcommand", sub, nil)
	}
}

func classifyTerraform(c *segmentCtx) {
	sub := c.subcommand()
	args := c.joinedArgs()
	switch sub {
	case "destroy":
		c.add(tierCritical, riskIrreversible, "destroys managed infrastructure", args, nil)
	case "apply":
		if c.hasFlag("--auto-approve", "-auto-approve") {
			c.add(tierCritical, riskExternal, "applies infrastructure changes without its own approval", args, nil)
			return
		}
		c.add(tierCritical, riskExternal, "applies infrastructure changes", args, nil)
	case "plan", "show", "output", "validate", "fmt", "version", "providers":
		c.add(tierObserve, riskObserve, "reads infrastructure state", args, nil)
	case "import", "state", "taint", "untaint":
		c.add(tierBounded, riskExternal, "changes infrastructure state tracking", args, nil)
	case "init", "get":
		c.add(tierRecoverable, riskWrite, "initialises a working directory", args, nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised terraform subcommand", sub, nil)
	}
}

// awsUnrecoverableOperations destroy a resource that cannot be recreated from
// anything on this host. Matched against the operation token, exactly.
//
// The list has to name the operation, not the service. Matching the service —
// the rule this replaced matched any command line containing "route53" — also
// caught `aws route53 list-hosted-zones` and asked for an individual approval
// on a read. The cost of that mistake is not symmetric: an operation missing
// from this list still lands in the `delete-` branch below, which is T2 and can
// be cleared by one "Allow all" in the approval panel, so a missing entry
// silently turns "cannot be batched" into "batched".
var awsUnrecoverableOperations = map[string]bool{
	"rb":                  true,
	"delete-bucket":       true,
	"terminate-instances": true,
	"delete-db-instance":  true,
	"delete-cluster":      true,
	"delete-stack":        true,
	"delete-table":        true,
	"delete-key-pair":     true,
	"delete-volume":       true,
	// A hosted zone carries the DNS records for a whole domain. Deleting one
	// (with --force, since AWS requires an empty zone otherwise) takes the
	// domain off the air, and the records are not recoverable from this host.
	"delete-hosted-zone": true,
}

// awsReadOnlyOperations change nothing. The list-*/describe-*/get-*/head-*
// families are recognised by prefix; these are the ones that do not fit.
var awsReadOnlyOperations = map[string]bool{
	"ls": true, "presign": true, "wait": true, "help": true, "batch-get-item": true,
}

// awsValueFlags are the global aws options that consume the following
// argument. Without knowing them, `aws --profile prod s3 cp ...` would read
// "prod" as the service and "s3" as the operation.
var awsValueFlags = map[string]bool{
	"--endpoint-url": true, "--output": true, "--query": true,
	"--profile": true, "--region": true, "--ca-bundle": true,
	"--cli-read-timeout": true, "--cli-connect-timeout": true,
	"--cli-binary-format": true,
}

// awsCommand returns the service and operation of an aws invocation, which is
// shaped `aws [global options] <service> <operation> [parameters...]`.
func (c *segmentCtx) awsCommand() (service, operation string) {
	positional := make([]string, 0, 2)
	skipNext := false
	for _, arg := range c.args {
		text := arg.Text
		if skipNext {
			skipNext = false
			continue
		}
		if text == "--" {
			break
		}
		if strings.HasPrefix(text, "--") {
			name := text
			if eq := strings.Index(name, "="); eq >= 0 {
				name = name[:eq]
			} else if awsValueFlags[name] {
				skipNext = true
			}
			continue
		}
		if strings.HasPrefix(text, "-") && len(text) > 1 {
			continue
		}
		positional = append(positional, strings.ToLower(text))
		if len(positional) == 2 {
			break
		}
	}
	if len(positional) > 0 {
		service = positional[0]
	}
	if len(positional) > 1 {
		operation = positional[1]
	}
	return service, operation
}

// classifyAWS scores an aws invocation by its service and operation.
//
// It used to search the whole command line for substrings like "get", "list"
// and "delete". Those appear inside bucket names, keys and paths, so
// `aws s3 cp ./dist s3://target-bucket/` matched "get" (inside "target") and
// was scored as reading cloud state — T0, no approval, for an upload.
// Matching the operation token removes the class of error rather than the
// instance.
func classifyAWS(c *segmentCtx) {
	args := c.joinedArgs()
	service, operation := c.awsCommand()
	if operation == "" {
		c.add(tierBounded, riskUndecidable, "unrecognised aws invocation", args, nil)
		return
	}
	target := service + " " + operation
	if awsUnrecoverableOperations[operation] {
		c.add(tierCritical, riskIrreversible, "removes cloud resources with no local copy", target, nil)
		return
	}
	switch {
	case operation == "change-resource-record-sets":
		c.add(tierCritical, riskExternal, "changes public DNS records", target, nil)
	case awsReadOnlyOperations[operation] ||
		strings.HasPrefix(operation, "list-") || strings.HasPrefix(operation, "describe-") ||
		strings.HasPrefix(operation, "get-") || strings.HasPrefix(operation, "head-"):
		c.add(tierObserve, riskObserve, "reads cloud state", target, nil)
	case operation == "cp" || operation == "mv" || operation == "sync":
		// A bucket copy is a network copy in one direction or the other, which
		// the policy scores as T2 undecidable, the same as scp.
		c.add(tierBounded, riskUndecidable, "copies objects to or from a bucket", target, nil)
	case operation == "rm" || strings.HasPrefix(operation, "delete-") ||
		strings.HasPrefix(operation, "remove-") || strings.HasPrefix(operation, "terminate-"):
		c.add(tierBounded, riskExternal, "deletes cloud resources", target, nil)
	case strings.HasPrefix(operation, "put-") || strings.HasPrefix(operation, "create-") ||
		strings.HasPrefix(operation, "update-") || strings.HasPrefix(operation, "modify-") ||
		strings.HasPrefix(operation, "attach-") || strings.HasPrefix(operation, "detach-") ||
		strings.HasPrefix(operation, "associate-") || strings.HasPrefix(operation, "disassociate-") ||
		strings.HasPrefix(operation, "start-") || strings.HasPrefix(operation, "stop-") ||
		strings.HasPrefix(operation, "reboot-") || strings.HasPrefix(operation, "restore-") ||
		strings.HasPrefix(operation, "enable-") || strings.HasPrefix(operation, "disable-") ||
		strings.HasPrefix(operation, "register-") || strings.HasPrefix(operation, "authorize-") ||
		strings.HasPrefix(operation, "revoke-") || strings.HasPrefix(operation, "import-") ||
		strings.HasPrefix(operation, "run-") || strings.HasPrefix(operation, "invoke-") ||
		strings.HasPrefix(operation, "send-") || strings.HasPrefix(operation, "reset-") ||
		strings.HasPrefix(operation, "cancel-") || strings.HasPrefix(operation, "apply-"):
		c.add(tierBounded, riskExternal, "changes cloud resources", target, nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised cloud operation", target, nil)
	}
}

// classifyIP scores network reconfiguration, which is the classic way to lose a
// remote session.
func classifyIP(c *segmentCtx) {
	args := strings.ToLower(c.joinedArgs())
	switch {
	case strings.Contains(args, "link set") && strings.Contains(args, "down"):
		c.add(tierCritical, riskSelfLock, "takes a network interface down", c.joinedArgs(), nil)
	case strings.Contains(args, "route del"), strings.Contains(args, "route delete"), strings.Contains(args, "route replace"), strings.Contains(args, "route change"):
		c.add(tierCritical, riskSelfLock, "changes routing, which can cut the session", c.joinedArgs(), nil)
	case strings.Contains(args, "addr del"), strings.Contains(args, "addr flush"):
		c.add(tierCritical, riskSelfLock, "removes an interface address", c.joinedArgs(), nil)
	case strings.Contains(args, "addr"), strings.Contains(args, "link"), strings.Contains(args, "route"):
		if strings.Contains(args, "show") || strings.Contains(args, "list") || args == "" {
			c.add(tierObserve, riskObserve, "reads network configuration", c.joinedArgs(), nil)
			return
		}
		c.add(tierBounded, riskExposure, "changes network configuration", c.joinedArgs(), nil)
	case args == "", strings.Contains(args, "show"), strings.Contains(args, "list"):
		c.add(tierObserve, riskObserve, "reads network configuration", c.joinedArgs(), nil)
	default:
		c.add(tierBounded, riskUndecidable, "unrecognised network operation", c.joinedArgs(), nil)
	}
}

func classifyInit(c *segmentCtx) {
	args := c.joinedArgs()
	for _, operand := range c.operands() {
		if operand.Text == "0" || operand.Text == "6" {
			c.add(tierCritical, riskSelfLock, "switches to a halt or reboot runlevel", args, nil)
			return
		}
	}
	c.add(tierBounded, riskUndecidable, "changes the init runlevel", args, nil)
}
