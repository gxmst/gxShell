package app

import (
	"context"
	"errors"
	"net"
	"strconv"
	"strings"

	"gxShell/backend/ai"
	"gxShell/backend/i18n"
	"gxShell/backend/types"
	"gxShell/backend/workflow"

	runtime "gxShell/internal/desktop"
)

// confirmInspection asks through the in-app approval panel, the same review
// surface as AI and CLI commands. The native dialog is only the fallback for a
// renderer that has not registered yet, as everywhere else.
func (a *App) confirmInspection(title, nativeMessage string, req cliApprovalPanelRequest) bool {
	return a.confirmOperation(context.Background(), title, nativeMessage, req)
}

func (a *App) confirmOperation(caller context.Context, title, nativeMessage string, req cliApprovalPanelRequest) bool {
	if result, ok := a.requestCliApprovalPanel(caller, req); ok {
		// A boolean confirmation authorizes the entire operation. Partial or
		// invented selections must never authorize unchecked batch items.
		for _, approved := range result.mask(req.Items) {
			if !approved {
				return false
			}
		}
		return len(req.Items) > 0
	}
	ctx := a.ctx.Get()
	if ctx == nil {
		return false
	}
	a.nativeDialogMu.Lock()
	answer, err := runtime.MessageDialog(ctx, runtime.MessageDialogOptions{Type: runtime.QuestionDialog, Title: title, Message: nativeMessage, DefaultButton: "No"})
	a.nativeDialogMu.Unlock()
	return err == nil && answer == "Yes"
}

// Host background is indexed by profile, while a terminal stays connected to
// its original endpoint even if that profile is later redirected elsewhere.
type inspectionTarget struct {
	types.SessionInfo
	dossierRevision uint64
}

func (target inspectionTarget) workflowTarget() workflow.InspectionTarget {
	return workflow.InspectionTarget{
		SessionID: target.ID, ProfileID: target.ProfileID, Target: target.Name,
		Generation: target.Generation, SSHEndpointID: target.EndpointID,
	}
}

func (target inspectionTarget) matchesRun(run workflow.Run) bool {
	return target.ID == run.SessionID && target.ProfileID == run.ProfileID &&
		(run.SessionGeneration == 0 || target.Generation == run.SessionGeneration) &&
		(run.SSHEndpointID == "" || target.EndpointID == run.SSHEndpointID)
}

func (target inspectionTarget) temporary() bool {
	return target.ProfileID == "" || strings.HasPrefix(target.ProfileID, "quick-")
}

func (target inspectionTarget) label() string {
	address := net.JoinHostPort(strings.Trim(target.Host, "[]"), strconv.Itoa(target.Port))
	if target.Username != "" {
		address = target.Username + "@" + address
	}
	if target.Name == "" || target.Name == address {
		return address
	}
	return target.Name + " (" + address + ")"
}

func (a *App) inspectionTarget(sessionID string) (inspectionTarget, error) {
	info, err := a.ssh.Get(sessionID)
	if err != nil || info.State != types.SessionConnected || strings.HasPrefix(sessionID, "exec-") {
		return inspectionTarget{}, errors.New(i18n.Text(a.uiLanguage(), "请选择已连接的 SSH 主机。", "Select a connected SSH host."))
	}
	target := inspectionTarget{SessionInfo: info, dossierRevision: a.inspections.DossierRevision(info.ProfileID)}
	if !target.temporary() && a.store != nil {
		profile, err := a.GetProfile(info.ProfileID)
		if err != nil || profile.EndpointID != info.EndpointID {
			return inspectionTarget{}, errors.New(i18n.Text(a.uiLanguage(), "此终端与已保存的主机配置不匹配。请核对连接地址和主机档案，重新连接后再巡检。", "This terminal no longer matches the saved host. Check the connection and host background, then reconnect before inspecting."))
		}
	}
	return target, nil
}

func (a *App) recheckInspectionTarget(expected inspectionTarget) error {
	current, err := a.inspectionTarget(expected.ID)
	if err != nil {
		return err
	}
	if current.Generation != expected.Generation || current.ProfileID != expected.ProfileID || current.EndpointID != expected.EndpointID || current.dossierRevision != expected.dossierRevision {
		return errors.New(i18n.Text(a.uiLanguage(), "SSH 连接或主机档案已变化，请重新确认。", "The SSH connection or host background changed. Review the inspection again."))
	}
	return nil
}

// Consent follows a saved route across reconnects, never across profile edits
// that change the actual server, account, jump host or session mode.
func (target inspectionTarget) inspectionConsentKey(workflow string, cfg ai.Config) string {
	if target.temporary() || target.EndpointID == "" {
		return ""
	}
	return strings.Join([]string{target.ProfileID, target.EndpointID, workflow, string(cfg.Provider), cfg.Model, strings.TrimRight(cfg.Endpoint, "/"),
		strconv.FormatUint(target.dossierRevision, 10)}, "\x00")
}

func (a *App) inspectionConsented(key string) bool {
	if key == "" {
		return false
	}
	_, ok := a.inspectionConsent.Load(key)
	return ok
}

func (a *App) rememberInspectionConsent(key string) {
	if key != "" {
		a.inspectionConsent.Store(key, struct{}{})
	}
}
