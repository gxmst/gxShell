import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bot, Check, Copy, History, Link2, ListChecks, MessageSquarePlus, Play, RefreshCw, Send, Server, Settings2, Square, Stethoscope, X } from "lucide-react";
import { types } from "../../../wailsjs/go/models";
import { AiChat, AiContinueChat, AiExecuteTools, CancelAiChat, GetAiConfig, GetAiUsage, ListAiModels, ResetAiUsage, SaveAiConfig } from "../../../wailsjs/go/app/App";
import { EventsOn } from "../../../wailsjs/runtime/runtime";
import { t } from "../../i18n";
import type { RunbookLaunch, Tab, Toast } from "../../types";
import { writeClipboardText } from "../../utils/clipboard";
import { MarkdownContent } from "./AiMarkdown";
import { InspectionPanel } from "./InspectionPanel";
import { InspectionEvaluation } from "./InspectionEvaluation";
import { InspectionStats } from "./InspectionStats";
import { ModalShell } from "../modals/ModalShell";
export { MarkdownContent } from "./AiMarkdown";
import { isRemoteSession } from "../../utils/sessionIdentity";
import { Label } from "../modals/ModalShell";
import { isImeComposing } from "../../utils/ime";

type ToolCallData = {
  id: string;
  type: string;
  function: { name: string; arguments: string };
  thoughtSignature?: string;
};

type ToolResultData = {
  toolCallId: string;
  content: string;
  executing: boolean;
  executed: boolean;
  rejected?: boolean;
};

type ChatMsg = {
  role: "user" | "assistant" | "tool";
  content: string;
  reasoningContent?: string;
  toolCalls?: ToolCallData[];
  toolCallId?: string;
  toolResults?: ToolResultData[];
  toolContinued?: boolean;
};

type ChatSession = {
  id: string;
  title: string;
  messages: ChatMsg[];
  createdAt: number;
  terminalSessionId?: string;
  terminalTitle?: string;
};

type AiStreamEvent = {
  chatId?: string;
  requestId?: string;
  content?: string;
  reasoningContent?: string;
  finish?: boolean;
  cancelled?: boolean;
  error?: string;
  toolCalls?: ToolCallData[];
  promptTokens?: number;
};

type BufferedAiEvent = {
  chatId: string;
  requestId: string;
  content: string;
  reasoningContent: string;
  finish: boolean;
  cancelled: boolean;
  error: string;
  toolCalls?: ToolCallData[];
  promptTokens?: number;
};

let sessionCounter = 0;

// A reload while a tool runs used to leave it "executing" forever, which kept
// the input disabled for that chat. The result is unknown, so it is recorded as
// such and not auto-sent: the next user message carries it to the model.
function recoverInterruptedTools(message: ChatMsg): ChatMsg {
  if (!message.toolResults?.some((result) => result.executing && !result.executed)) return message;
  const toolResults = message.toolResults.map((result) => result.executing && !result.executed ? {
    ...result,
    content: "INTERRUPTED: the app stopped while this tool was running. Whether it ran on the server is unknown; check before retrying.",
    executing: false,
    executed: true,
  } : result);
  return { ...message, toolResults, toolContinued: toolResults.every((result) => result.executed) || message.toolContinued };
}

function requestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `ai-req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function toApiMessages(messages: ChatMsg[]): types.AiMessage[] {
  const result: types.AiMessage[] = [];
  for (const message of messages) {
    if (message.role === "tool") continue;
    if (message.role === "assistant" && !message.content && !message.toolCalls?.length) continue;

    const apiMessage = new types.AiMessage({
      role: message.role,
      content: message.content,
      reasoningContent: message.reasoningContent || "",
      toolCallId: message.toolCallId || "",
    });
    if (message.toolCalls?.length) {
      apiMessage.toolCalls = message.toolCalls.map((toolCall) => new types.AiToolCall({
        id: toolCall.id,
        type: toolCall.type,
        thoughtSignature: toolCall.thoughtSignature,
        function: new types.AiFunctionCall({
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        }),
      }));
    }
    result.push(apiMessage);

    if (message.role === "assistant" && message.toolResults?.length && message.toolResults.every((item) => item.executed)) {
      for (const toolResult of message.toolResults) {
        result.push(new types.AiMessage({
          role: "tool",
          content: toolResult.content,
          toolCallId: toolResult.toolCallId,
        }));
      }
    }
  }
  return result;
}

function ToolCallBlock({ tc, result, onApprove, onReject, lang, disabled, disabledHint, targetLabel, onOpenRunbooks }: {
  tc: ToolCallData;
  result?: ToolResultData;
  onApprove: () => void;
  onReject: (reason: string) => void;
  lang: string;
  disabled: boolean;
  disabledHint: string;
  targetLabel: string;
  onOpenRunbooks?: (query: string) => void;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  let args: any = {};
  try { args = JSON.parse(tc.function.arguments); } catch {}

  const isCommand = tc.function.name === "execute_command";
  const isReadFile = tc.function.name === "read_file";
  const isRunbookSearch = tc.function.name === "search_runbooks";
  const cmdText = isCommand ? args.command : isReadFile ? `cat ${args.path}` : isRunbookSearch ? String(args.query || "") : tc.function.arguments;

  return (
    <div className="ai-tool-call">
      <div className="ai-tool-call-header">
        <Play size={10} className="text-accent" />
        <span className="text-[10px] font-semibold">
          {isCommand ? t(lang, "aiToolExecute") : isReadFile ? t(lang, "aiToolReadFile") : isRunbookSearch ? t(lang, "aiToolSearchRunbooks") : tc.function.name}
        </span>
        {!isRunbookSearch && <span className="ai-tool-target" title={targetLabel}>@ {targetLabel}</span>}
      </div>
      <code className="ai-tool-call-cmd">{cmdText}</code>
      {result?.executed && (result.rejected
        ? <div className="ai-tool-call-status">{t(lang, "aiToolRejected")}</div>
        : <pre className="ai-tool-call-result">{result.content.length > 2000 ? result.content.slice(0, 2000) + "\n... (truncated)" : result.content}</pre>
      )}
      {isRunbookSearch && result?.executed && !result.rejected && onOpenRunbooks &&
        <button className="btn-secondary" onClick={() => onOpenRunbooks(cmdText)}>{t(lang, "runbookTitle")}</button>}
      {result?.executing && <div className="ai-tool-call-status">{t(lang, "aiToolRunning")}</div>}
      {!result?.executed && !result?.executing && (
        <div className="ai-tool-call-actions">
          <button className="ai-tool-approve-btn" onClick={onApprove} disabled={disabled} title={disabled ? disabledHint : undefined}>
            <Check size={10} /> {t(lang, "aiRunTool")}
          </button>
          {/* Rejecting never touches the server, so it stays available while disconnected. */}
          <button className="mini-btn" onClick={() => setRejecting((value) => !value)}><X size={10} /> {t(lang, "aiRejectTool")}</button>
          {disabled && <span className="ai-tool-disabled-hint">{disabledHint}</span>}
        </div>
      )}
      {rejecting && !result?.executed && !result?.executing && (
        <div className="ai-tool-call-actions">
          <input className="input compact-input" value={reason} maxLength={300} placeholder={t(lang, "aiRejectReason")} aria-label={t(lang, "aiRejectReason")} onChange={(event) => setReason(event.target.value)} />
          <button className="mini-btn" onClick={() => onReject(reason.trim())}>{t(lang, "aiConfirmReject")}</button>
        </div>
      )}
    </div>
  );
}

export function AiPanel(props: {
  onOpenRunbooks?: (launch: RunbookLaunch) => void;
  locale: string;
  onNotify: (text: string, tone?: Toast["tone"]) => void;
  getTerminalLines: (id: string, lineCount: number) => string;
  activeTabId: string;
  tabs: Tab[];
}) {
  const { locale: propLocale, tabs: propTabs, activeTabId: propActiveTabId, onNotify: propOnNotify, getTerminalLines: propGetTerminalLines } = props;
  const lang = propLocale;
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    try {
      const stored = localStorage.getItem("gx:ai-sessions");
      if (stored) {
        const parsed = JSON.parse(stored) as ChatSession[];
        return parsed.map((session) => {
          const messages = [...(session.messages || [])].map(recoverInterruptedTools);
          const last = messages[messages.length - 1];
          if (last?.role === "assistant" && !last.content && !last.toolCalls?.length) messages.pop();
          return { ...session, messages };
        });
      }
    } catch {}
    return [];
  });
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    try { return localStorage.getItem("gx:ai-active-session") || ""; } catch { return ""; }
  });
  const [input, setInput] = useState("");
  const [streamingByChat, setStreamingByChat] = useState<Record<string, string>>({});
  const [usage, setUsage] = useState<types.AiTokenUsage | null>(null);
  // Input size the provider reported for each chat's latest request.
  const [lastPromptTokens, setLastPromptTokens] = useState<Record<string, number>>({});
  const [showSettings, setShowSettings] = useState(false);
  const [mode, setMode] = useState<"chat" | "inspection">("chat");
  const [evaluationOpen, setEvaluationOpen] = useState(false);
  const [provider, setProvider] = useState("openai");
  const [apiKey, setApiKey] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [model, setModel] = useState("");
  const [modelList, setModelList] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [showSessionList, setShowSessionList] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sessionsRef = useRef(sessions);
  const tabsRef = useRef(propTabs);
  const activeRequestsRef = useRef<Record<string, string>>({});
  const eventBufferRef = useRef<Map<string, BufferedAiEvent>>(new Map());
  const eventTimerRef = useRef<number | null>(null);
  sessionsRef.current = sessions;
  tabsRef.current = propTabs;

  const activeSession = sessions.find((session) => session.id === activeSessionId);
  const messages = useMemo(() => activeSession?.messages || [], [activeSession?.messages]);
  const boundTerminal = propTabs.find((tab) => tab.id === activeSession?.terminalSessionId);
  const boundTerminalSessionId = activeSession?.terminalSessionId || "";
  const targetConnected = isRemoteSession(boundTerminal);
  const activeStreaming = !!streamingByChat[activeSessionId];
  const activeHasPendingTools = messages.some((message) => message.toolResults?.some((result) => !result.executed));
  const activeHasExecutingTools = messages.some((message) => message.toolResults?.some((result) => result.executing));
  const activeHasUncontinuedTools = messages.some((message) => !!message.toolResults?.length && !message.toolContinued);
  const activeBindableTerminal = propTabs.find((tab) => tab.id === propActiveTabId && isRemoteSession(tab));

  const MAX_STORED_SESSIONS = 20;
  const MAX_MSG_LENGTH = 8000;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const trimmed = sessions.slice(0, MAX_STORED_SESSIONS).map((session) => ({
          ...session,
          messages: session.messages.map((message) => ({
            ...message,
            content: message.content.length > MAX_MSG_LENGTH ? message.content.slice(0, MAX_MSG_LENGTH) + "..." : message.content,
            reasoningContent: message.reasoningContent && message.reasoningContent.length > MAX_MSG_LENGTH
              ? message.reasoningContent.slice(0, MAX_MSG_LENGTH) + "..."
              : message.reasoningContent,
            toolResults: message.toolResults?.map((result) => ({
              ...result,
              content: result.content.length > MAX_MSG_LENGTH ? result.content.slice(0, MAX_MSG_LENGTH) + "..." : result.content,
            })),
          })),
        }));
        localStorage.setItem("gx:ai-sessions", JSON.stringify(trimmed));
      } catch {}
    }, 400);
    return () => window.clearTimeout(timer);
  }, [sessions]);

  useEffect(() => {
    try { localStorage.setItem("gx:ai-active-session", activeSessionId); } catch {}
  }, [activeSessionId]);

  useEffect(() => { GetAiUsage().then(setUsage).catch(() => {}); }, []);

  useEffect(() => {
    GetAiConfig().then((cfg: any) => {
      setProvider(cfg.provider || "openai");
      setApiKey(cfg.apiKey || "");
      setEndpoint(cfg.endpoint || "");
      setModel(cfg.model || "");
    }).catch(() => {});
  }, []);

  const loadSettings = useCallback(() => {
    GetAiConfig().then((cfg: any) => {
      setProvider(cfg.provider || "openai");
      setApiKey(cfg.apiKey || "");
      setEndpoint(cfg.endpoint || "");
      setModel(cfg.model || "");
    }).catch(() => {});
  }, []);

  const onNotifyRef = useRef(propOnNotify);
  onNotifyRef.current = propOnNotify;

  const flushBufferedEvents = useCallback(() => {
    eventTimerRef.current = null;
    const buffered = Array.from(eventBufferRef.current.values());
    eventBufferRef.current.clear();
    if (buffered.length === 0) return;

    setSessions((previous) => previous.map((session) => {
      const events = buffered.filter((event) => event.chatId === session.id);
      if (events.length === 0) return session;
      let nextMessages = [...session.messages];
      for (const event of events) {
        const lastIndex = nextMessages.length - 1;
        const last = nextMessages[lastIndex];
        if (last?.role === "assistant") {
          const updated: ChatMsg = {
            ...last,
            content: last.content + event.content,
            reasoningContent: (last.reasoningContent || "") + event.reasoningContent,
          };
          if (event.toolCalls?.length && event.finish) {
            updated.toolCalls = event.toolCalls;
            updated.toolResults = event.toolCalls.map((toolCall) => ({
              toolCallId: toolCall.id,
              content: "",
              executing: false,
              executed: false,
            }));
          }
          nextMessages[lastIndex] = updated;
        }
        const updatedLast = nextMessages[nextMessages.length - 1];
        if ((event.error || event.cancelled) && updatedLast?.role === "assistant" && !updatedLast.content && !updatedLast.toolCalls?.length) {
          nextMessages = nextMessages.slice(0, -1);
        }
      }
      return { ...session, messages: nextMessages };
    }));

    const completedChats = new Set<string>();
    for (const event of buffered) {
      if (!event.finish && !event.error && !event.cancelled) continue;
      if (activeRequestsRef.current[event.chatId] !== event.requestId) continue;
      delete activeRequestsRef.current[event.chatId];
      completedChats.add(event.chatId);
      if (event.promptTokens) setLastPromptTokens((previous) => ({ ...previous, [event.chatId]: event.promptTokens || 0 }));
      if (event.error && !event.cancelled) onNotifyRef.current(event.error, "error");
    }
    if (completedChats.size > 0) {
      setStreamingByChat((previous) => {
        const next = { ...previous };
        completedChats.forEach((chatId) => delete next[chatId]);
        return next;
      });
      GetAiUsage().then(setUsage).catch(() => {});
    }
  }, []);

  const enqueueStreamEvent = useCallback((data: AiStreamEvent) => {
    const chatId = data.chatId || "";
    const currentRequestId = data.requestId || "";
    if (!chatId || !currentRequestId || activeRequestsRef.current[chatId] !== currentRequestId) return;
    const key = `${chatId}\u0000${currentRequestId}`;
    const existing = eventBufferRef.current.get(key) || {
      chatId,
      requestId: currentRequestId,
      content: "",
      reasoningContent: "",
      finish: false,
      cancelled: false,
      error: "",
    };
    existing.content += data.content || "";
    existing.reasoningContent += data.reasoningContent || "";
    existing.finish = existing.finish || !!data.finish;
    existing.cancelled = existing.cancelled || !!data.cancelled;
    existing.error = existing.error || data.error || "";
    if (data.toolCalls?.length) existing.toolCalls = data.toolCalls;
    if (data.promptTokens) existing.promptTokens = data.promptTokens;
    eventBufferRef.current.set(key, existing);
    if (eventTimerRef.current === null) {
      eventTimerRef.current = window.setTimeout(flushBufferedEvents, 75);
    }
  }, [flushBufferedEvents]);

  useEffect(() => {
    const offChunk = EventsOn("ai:chunk", (data: AiStreamEvent) => enqueueStreamEvent(data));
    const offError = EventsOn("ai:error", (data: AiStreamEvent) => enqueueStreamEvent(data));
    return () => {
      offChunk();
      offError();
      if (eventTimerRef.current !== null) window.clearTimeout(eventTimerRef.current);
      eventTimerRef.current = null;
    };
  }, [enqueueStreamEvent]);

  const launchAiRequest = useCallback((session: ChatSession, apiMessages: types.AiMessage[], terminalContext: string, continuing: boolean) => {
    const currentRequestId = requestId();
    const target = tabsRef.current.find((tab) => tab.id === session.terminalSessionId);
    const toolsEnabled = isRemoteSession(target);
    activeRequestsRef.current[session.id] = currentRequestId;
    setStreamingByChat((previous) => ({ ...previous, [session.id]: currentRequestId }));

    const request = new types.AiChatRequest({
      messages: apiMessages,
      context: terminalContext,
      sessionId: toolsEnabled ? session.terminalSessionId || "" : "",
      chatId: session.id,
      requestId: currentRequestId,
      enableTools: toolsEnabled,
    });
    const invoke = continuing ? AiContinueChat : AiChat;
    invoke(request).catch((error) => enqueueStreamEvent({
      chatId: session.id,
      requestId: currentRequestId,
      finish: true,
      error: `${continuing ? "Continue chat" : "Chat"} failed: ${String(error)}`,
    }));
    return currentRequestId;
  }, [enqueueStreamEvent]);

  const executeToolsAndContinue = useCallback(async (chatId: string, toolCalls: ToolCallData[]) => {
    const toolCallIds = toolCalls.map((toolCall) => toolCall.id).filter(Boolean);
    if (toolCallIds.length === 0) return;
    const session = sessionsRef.current.find((item) => item.id === chatId);
    const target = tabsRef.current.find((tab) => tab.id === session?.terminalSessionId);
    if (!session || !isRemoteSession(target)) {
      onNotifyRef.current(t(lang, "aiTargetDisconnected"), "error");
      return;
    }

    setSessions((previous) => previous.map((item) => item.id !== chatId ? item : {
      ...item,
      messages: item.messages.map((message) => !message.toolResults?.some((result) => toolCallIds.includes(result.toolCallId)) ? message : {
        ...message,
        toolResults: message.toolResults.map((result) => toolCallIds.includes(result.toolCallId) ? { ...result, executing: true } : result),
      }),
    }));

    try {
      const outputs = await AiExecuteTools(target.id, toolCallIds);
      setSessions((previous) => previous.map((item) => item.id !== chatId ? item : {
        ...item,
        messages: item.messages.map((message) => !message.toolResults?.some((result) => toolCallIds.includes(result.toolCallId)) ? message : {
          ...message,
          toolResults: message.toolResults.map((result) => toolCallIds.includes(result.toolCallId) ? {
            ...result,
            content: outputs?.[result.toolCallId] || "Error: missing tool result",
            executing: false,
            executed: true,
          } : result),
        }),
      }));
    } catch (error) {
      onNotifyRef.current("Tool execution failed: " + String(error), "error");
      setSessions((previous) => previous.map((item) => item.id !== chatId ? item : {
        ...item,
        messages: item.messages.map((message) => !message.toolResults?.some((result) => toolCallIds.includes(result.toolCallId)) ? message : {
          ...message,
          toolResults: message.toolResults.map((result) => toolCallIds.includes(result.toolCallId) ? {
            ...result,
            content: "Error: " + String(error),
            executing: false,
            executed: true,
          } : result),
        }),
      }));
    }
  }, [lang]);

  // A rejection is sent back as the tool result so the model can change course
  // instead of the chat staying blocked on a call the user will not run.
  const rejectTools = useCallback((chatId: string, toolCallIds: string[], reason: string) => {
    if (toolCallIds.length === 0) return;
    const content = "REJECTED: the user declined to run this tool call." + (reason ? " Reason: " + reason : "") + " Do not retry the same call; ask or choose another approach.";
    setSessions((previous) => previous.map((item) => item.id !== chatId ? item : {
      ...item,
      messages: item.messages.map((message) => !message.toolResults?.some((result) => toolCallIds.includes(result.toolCallId)) ? message : {
        ...message,
        toolResults: message.toolResults.map((result) => toolCallIds.includes(result.toolCallId) && !result.executed && !result.executing
          ? { ...result, content, executing: false, executed: true, rejected: true } : result),
      }),
    }));
  }, []);

  useEffect(() => {
    for (const session of sessions) {
      if (activeRequestsRef.current[session.id]) continue;
      let toolMessageIndex = -1;
      for (let index = session.messages.length - 1; index >= 0; index -= 1) {
        const message = session.messages[index];
        if (message.role !== "assistant" || !message.toolResults?.length || message.toolContinued) continue;
        if (!message.toolResults.every((result) => result.executed) || message.toolResults.some((result) => result.executing)) continue;
        toolMessageIndex = index;
        break;
      }
      if (toolMessageIndex < 0) continue;

      const apiMessages = toApiMessages(session.messages);
      setSessions((previous) => previous.map((item) => {
        if (item.id !== session.id) return item;
        const nextMessages = item.messages.map((message, index) => index === toolMessageIndex ? { ...message, toolContinued: true } : message);
        return { ...item, messages: [...nextMessages, { role: "assistant", content: "" }] };
      }));
      let terminalContext = "";
      if (session.terminalSessionId) {
        try { terminalContext = propGetTerminalLines(session.terminalSessionId, 10); } catch {}
      }
      launchAiRequest(session, apiMessages, terminalContext, true);
    }
  }, [sessions, launchAiRequest, propGetTerminalLines]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  const newSession = useCallback(() => {
    const id = "ai-sess-" + Date.now() + "-" + (++sessionCounter);
    const candidate = tabsRef.current.find((tab) => tab.id === propActiveTabId && isRemoteSession(tab));
    const session: ChatSession = {
      id,
      title: t(lang, "aiNewChat") + " " + (sessionsRef.current.length + 1),
      messages: [],
      createdAt: Date.now(),
      terminalSessionId: candidate?.id,
      terminalTitle: candidate?.title,
    };
    // Bound the in-memory list to what persistence keeps. Messages hold
    // reasoning and tool output that is never written back to storage, so
    // without this a long-lived panel grows without limit while localStorage
    // stays at MAX_STORED_SESSIONS. A chat with a request in flight is never
    // dropped: its stream events would have nowhere to land.
    setSessions((previous) => {
      const next = [session, ...previous];
      if (next.length <= MAX_STORED_SESSIONS) return next;
      const keep = new Set(next.slice(0, MAX_STORED_SESSIONS).map((item) => item.id));
      for (const chatId of Object.keys(activeRequestsRef.current)) keep.add(chatId);
      return next.filter((item) => keep.has(item.id));
    });
    setActiveSessionId(id);
    setInput("");
  }, [lang, propActiveTabId]);

  useEffect(() => {
    if (sessions.length === 0 && !activeSessionId) {
      newSession();
    } else if (sessions.length > 0 && !sessions.some((session) => session.id === activeSessionId)) {
      setActiveSessionId(sessions[0].id);
    }
  }, [sessions, activeSessionId, newSession]);

  const switchSession = useCallback((id: string) => {
    setActiveSessionId(id);
    setShowSessionList(false);
  }, []);

  const deleteSession = useCallback((id: string) => {
    const currentRequestId = activeRequestsRef.current[id];
    if (currentRequestId) CancelAiChat(id, currentRequestId).catch(() => {});
    // Drop the request bookkeeping with the session. A cancelled stream may
    // never send a terminal event, and a leftover entry would keep the deleted
    // chat flagged as streaming — and, because the entry is keyed by chat id,
    // would also make a later event for that id look current.
    delete activeRequestsRef.current[id];
    setStreamingByChat((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
    setSessions((previous) => previous.filter((session) => session.id !== id));
    setActiveSessionId((current) => {
      if (current !== id) return current;
      const remaining = sessionsRef.current.filter((session) => session.id !== id);
      return remaining[0]?.id || "";
    });
  }, []);

  const saveSettings = useCallback(async () => {
    try {
      await SaveAiConfig(provider, apiKey, endpoint, model);
      setShowSettings(false);
      onNotifyRef.current(t(lang, "aiSettingsSaved"), "success");
    } catch (error) {
      onNotifyRef.current("Save failed: " + String(error), "error");
    }
  }, [provider, apiKey, endpoint, model, lang]);

  const fetchModels = useCallback(async () => {
    setFetchingModels(true);
    try {
      const models = await ListAiModels(provider, apiKey, endpoint);
      setModelList(models || []);
      if (!models || models.length === 0) onNotifyRef.current(t(lang, "aiNoModels"), "info");
    } catch (error) {
      onNotifyRef.current(String(error), "error");
    } finally {
      setFetchingModels(false);
    }
  }, [provider, apiKey, endpoint, lang]);

  const sendChat = useCallback((userText: string, explicitContext?: string) => {
    const text = userText.trim();
    const session = sessionsRef.current.find((item) => item.id === activeSessionId);
    if (!text || !session || activeRequestsRef.current[session.id]) return;
    if (!model) {
      onNotifyRef.current(t(lang, "aiNotConfigured"), "error");
      return;
    }

    let terminalContext = explicitContext || "";
    if (explicitContext === undefined && session.terminalSessionId) {
      try { terminalContext = propGetTerminalLines(session.terminalSessionId, 10); } catch {}
    }
    const userMessage: ChatMsg = { role: "user", content: text };
    const assistantMessage: ChatMsg = { role: "assistant", content: "" };
    const nextMessages = [...session.messages, userMessage];
    const updatedSession: ChatSession = {
      ...session,
      title: session.messages.length === 0 ? text.slice(0, 30) + (text.length > 30 ? "..." : "") : session.title,
      messages: [...nextMessages, assistantMessage],
    };
    setSessions((previous) => previous.map((item) => item.id === session.id ? updatedSession : item));
    setInput("");
    launchAiRequest(updatedSession, toApiMessages(nextMessages), terminalContext, false);
  }, [activeSessionId, model, lang, propGetTerminalLines, launchAiRequest]);

  const send = useCallback(() => sendChat(input), [input, sendChat]);

  const diagnose = useCallback(() => {
    if (activeStreaming) return;
    let terminalContext = "";
    if (boundTerminalSessionId) {
      try { terminalContext = propGetTerminalLines(boundTerminalSessionId, 30); } catch {}
    }
    const prompt = terminalContext
      ? t(lang, "aiDiagnose")
      : t(lang, "aiDiagnose") + " (" + t(lang, "aiNoTerminalOutput") + ")";
    sendChat(prompt, terminalContext);
  }, [activeStreaming, boundTerminalSessionId, propGetTerminalLines, lang, sendChat]);

  const cancelStreaming = useCallback(() => {
    const currentRequestId = activeRequestsRef.current[activeSessionId];
    if (!activeSessionId || !currentRequestId) return;
    CancelAiChat(activeSessionId, currentRequestId).then((cancelled) => {
      if (!cancelled && activeRequestsRef.current[activeSessionId] === currentRequestId) {
        enqueueStreamEvent({ chatId: activeSessionId, requestId: currentRequestId, finish: true, cancelled: true });
      }
    }).catch((error) => enqueueStreamEvent({
      chatId: activeSessionId,
      requestId: currentRequestId,
      finish: true,
      error: "Cancel failed: " + String(error),
    }));
  }, [activeSessionId, enqueueStreamEvent]);

  const rebindTarget = useCallback(() => {
    const target = tabsRef.current.find((tab) => tab.id === propActiveTabId && isRemoteSession(tab));
    if (!target) {
      onNotifyRef.current(t(lang, "aiNoConnectedTarget"), "error");
      return;
    }
    setSessions((previous) => previous.map((session) => {
      if (session.id !== activeSessionId) return session;
      return {
        ...session,
        terminalSessionId: target.id,
        terminalTitle: target.title,
        // Tool authorizations are scoped to the old terminal. Treat any calls
        // that were not started as blocked so the conversation can continue
        // against the newly bound target without ever running them there.
        messages: session.messages.map((message) => !message.toolResults?.some((result) => !result.executed) ? message : {
          ...message,
          toolResults: message.toolResults.map((result) => result.executed ? result : {
            ...result,
            content: "BLOCKED: terminal target changed before execution",
            executing: false,
            executed: true,
          }),
        }),
      };
    }));
  }, [activeSessionId, propActiveTabId, lang]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    // Enter sends, but it also commits an IME candidate while a composition is
    // open -- which is how a pinyin user finishes a word, so sending there would
    // deliver the half-typed text.
    if (isImeComposing(event)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  let terminalContextReady = false;
  if (boundTerminalSessionId) {
    try { terminalContextReady = !!propGetTerminalLines(boundTerminalSessionId, 1); } catch {}
  }
  const assistantStatus = model
    ? `${model} · ${(apiKey || provider === "ollama") ? (terminalContextReady ? t(lang, "aiContextReady") : t(lang, "aiNoContext")) : t(lang, "aiNoApiKey")}`
    : t(lang, "aiNotConfigured");
  const assistantReady = !!model && (!!apiKey || provider === "ollama");
  const targetLabel = boundTerminal?.title || activeSession?.terminalTitle || boundTerminalSessionId || t(lang, "aiNoTarget");
  const targetState = targetConnected ? t(lang, "aiTargetConnected") : boundTerminalSessionId ? t(lang, "aiTargetDisconnected") : t(lang, "aiNoTarget");
  const targetLocked = activeStreaming || activeHasExecutingTools;
  const canRebindTarget = !!activeBindableTerminal && activeBindableTerminal.id !== boundTerminalSessionId && !targetLocked;

  return (
    <div className="ai-panel" style={{ position: "relative" }}>
      <div className="ai-header">
        <div className="ai-mode-tabs" role="tablist" aria-label={t(lang, "aiAssistant")}>
          <button role="tab" aria-selected={mode === "chat"} onClick={() => setMode("chat")}>{t(lang, "aiChatMode")}</button>
          <button role="tab" aria-selected={mode === "inspection"} onClick={() => setMode("inspection")}>{t(lang, "aiInspectionMode")}</button>
        </div>
        <div className="ai-header-heading">
          <span className={`ai-header-state ${assistantReady ? "ready" : ""}`} />
          <span className="ai-header-copy">
            <strong>{mode === "inspection" ? t(lang, "inspectionTitle") : activeSession?.title || t(lang, "aiAssistant")}</strong>
            <small>{assistantStatus}</small>
          </span>
        </div>
        <div className="panel-page-actions">
          {mode === "chat" && <>
            <button className="panel-page-action" onClick={newSession} title={t(lang, "aiNewChat")}><MessageSquarePlus size={11} /></button>
            <button className={`panel-page-action ${showSessionList ? "active" : ""}`} onClick={() => setShowSessionList((value) => !value)} title={t(lang, "aiChatHistory")}><History size={11} /></button>
          </>}
          <button className={`panel-page-action ${showSettings ? "active" : ""}`} onClick={() => { setShowSettings((value) => !value); if (!showSettings) loadSettings(); }} title={t(lang, "aiSettings")}><Settings2 size={11} /></button>
          {mode === "chat" && <button className="panel-page-action panel-page-action-primary" onClick={diagnose} disabled={activeStreaming} title={t(lang, "aiDiagnose")}><Stethoscope size={11} /></button>}
        </div>
      </div>

      {mode === "chat" && <div className={`ai-target-bar ${targetConnected ? "connected" : "disconnected"}`}>
        <Server size={11} />
        <span className="ai-target-copy" title={targetLabel}>{t(lang, "aiTarget")}: <strong>{targetLabel}</strong> · {targetState}</span>
        <button className="mini-btn" onClick={rebindTarget} disabled={!canRebindTarget} title={targetLocked ? t(lang, "aiTargetLocked") : t(lang, "aiBindActiveTarget")}>
          <Link2 size={10} />
        </button>
      </div>}

      {mode === "chat" && showSessionList && (
        <div className="ai-settings-popup">
          <div className="ai-settings-popup-header">
            <span className="text-[11px] font-semibold text-accent">{t(lang, "aiChatHistory")}</span>
            <button className="mini-btn" onClick={() => setShowSessionList(false)}><X size={10} /></button>
          </div>
          <div className="ai-session-list">
            {sessions.length === 0 && <div className="text-[10px] text-muted p-2">{t(lang, "aiNoChats")}</div>}
            {sessions.map((session) => (
              <div key={session.id} className={`ai-session-item ${session.id === activeSessionId ? "active" : ""}`} onClick={() => switchSession(session.id)}>
                <span className="ai-session-title truncate">{streamingByChat[session.id] ? "● " : ""}{session.title}</span>
                <button className="mini-btn text-[9px] opacity-40 hover:opacity-100" onClick={(event) => { event.stopPropagation(); deleteSession(session.id); }}><X size={8} /></button>
              </div>
            ))}
          </div>
        </div>
      )}

      {showSettings && (
        <div className="ai-settings-popup">
          <div className="ai-settings-popup-header">
            <span className="text-[11px] font-semibold text-accent">{t(lang, "aiSettings")}</span>
            <button className="mini-btn" onClick={() => setShowSettings(false)}><X size={10} /></button>
          </div>
          <div className="ai-settings-popup-body">
            <Label text={t(lang, "aiProtocol")}>
              <select className="input compact-input" value={provider === "custom" ? "openai" : provider} onChange={(event) => {
                setProvider(event.target.value); setApiKey(""); setEndpoint(""); setModel(""); setModelList([]);
              }}>
                <option value="openai">{t(lang, "aiOpenAICompatible")}</option>
                <option value="anthropic">Anthropic / Claude</option>
                <option value="gemini">Google Gemini</option>
                <option value="ollama">Ollama</option>
              </select>
            </Label>
            {(provider === "openai" || provider === "custom") && <>
            <Label text={t(lang, "aiPreset")}>
              <select className="input compact-input" value={endpoint === "https://api.deepseek.com/v1" ? "deepseek" : "custom"} onChange={(event) => {
                if (event.target.value === "deepseek") {
                  setEndpoint("https://api.deepseek.com/v1");
                  setModel("deepseek-chat");
                } else {
                  setEndpoint("");
                  setModel("");
                }
                setModelList([]);
                setApiKey("");
              }}>
                <option value="custom">{t(lang, "aiOpenAICompatible")}</option>
                <option value="deepseek">DeepSeek</option>
              </select>
            </Label>
            </>}
            <Label text={t(lang, "aiApiKey")}><input className="input compact-input" type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sk-..." /></Label>
            <Label text={t(lang, "aiEndpoint")}><input className="input compact-input" value={endpoint} onChange={(event) => { setEndpoint(event.target.value); setModelList([]); }} placeholder={provider === "anthropic" ? "https://api.anthropic.com/v1" : provider === "gemini" ? "https://generativelanguage.googleapis.com/v1beta" : provider === "ollama" ? "http://localhost:11434" : "https://api.openai.com/v1"} /></Label>
            <Label text={t(lang, "aiModel")}>
              <div className="flex gap-1 items-center">
                {modelList.length > 0 ? (
                  <select className="input compact-input flex-1" value={model} onChange={(event) => setModel(event.target.value)}>
                    <option value="">{t(lang, "aiSelectModel")}</option>
                    {modelList.map((item) => <option key={item} value={item}>{item}</option>)}
                  </select>
                ) : (
                  <input className="input compact-input flex-1" value={model} onChange={(event) => setModel(event.target.value)} placeholder={t(lang, "aiModelNameHint")} />
                )}
                <button className={`mini-btn ${fetchingModels ? "animate-spin" : ""}`} onClick={fetchModels} disabled={fetchingModels} title={t(lang, "aiFetchModels")}><RefreshCw size={10} /></button>
              </div>
            </Label>
            <button className="btn-primary w-full text-[10px] mt-1" onClick={saveSettings}>{t(lang, "save")}</button>
            {/* Evaluation tests the saved model, not a server, so it lives here. */}
            <button className="btn-secondary w-full text-[10px]" onClick={() => { setShowSettings(false); setEvaluationOpen(true); }}>{t(lang, "inspectionEvaluation")}</button>
          </div>
        </div>
      )}

      {evaluationOpen && <ModalShell ariaLabel={t(lang, "inspectionEvaluation")} className="inspection-report-modal" onClose={() => setEvaluationOpen(false)}>
        <div className="inspection-report-toolbar"><strong>{t(lang, "inspectionEvaluation")}</strong><button className="mini-btn" aria-label={t(lang, "close")} onClick={() => setEvaluationOpen(false)}><X size={16} /></button></div>
        <div className="inspection-report-scroll"><InspectionStats locale={lang} onError={(message) => onNotifyRef.current(message, "error")} /><InspectionEvaluation locale={lang} onError={(message) => onNotifyRef.current(message, "error")} /></div>
      </ModalShell>}

      {mode === "inspection" ? <InspectionPanel locale={lang} tabs={propTabs} activeTabId={propActiveTabId} onNotify={propOnNotify} onOpenRunbooks={props.onOpenRunbooks} /> : <>
      <div className="ai-messages" ref={scrollRef}>
        {messages.length === 0 && (
          <div className="ai-empty">
            <Bot size={28} className="text-muted mb-2" />
            <div className="text-[11px] text-muted">{t(lang, "aiInputPlaceholder")}</div>
          </div>
        )}
        {messages.map((message, index) => {
          const messageStreaming = activeStreaming && index === messages.length - 1 && message.role === "assistant";
          return (
            <div key={index} className={message.role === "user" ? "ai-msg-user" : message.role === "tool" ? "ai-msg-tool" : "ai-msg-assistant"}>
              {message.role === "assistant" && <Bot size={12} className="ai-msg-icon" />}
              <div className="ai-msg-content">
                {message.role === "assistant" && message.content ? (
                  messageStreaming ? <span className="ai-stream-text">{message.content}</span> : <MarkdownContent content={message.content} />
                ) : message.role === "assistant" && messageStreaming && !message.content ? (
                  <span className="ai-typing-indicator"><span /><span /><span /></span>
                ) : message.role === "assistant" && !message.content && !message.toolCalls ? null : message.role === "user" ? message.content : ""}

                {message.toolCalls && (() => {
                  const pending = message.toolCalls.filter((toolCall) => {
                    const result = message.toolResults?.find((item) => item.toolCallId === toolCall.id);
                    return !result?.executed && !result?.executing;
                  });
                  return (
                    <>
                      {pending.length > 1 && (
                        <div className="ai-tool-call-bulk">
                          <button className="ai-tool-approve-btn" disabled={!targetConnected} title={!targetConnected ? t(lang, "aiTargetDisconnected") : undefined} onClick={() => activeSession && executeToolsAndContinue(activeSession.id, pending)}>
                            <ListChecks size={10} /> {t(lang, "aiRunAllTools")} ({pending.length})
                          </button>
                          <button className="mini-btn" onClick={() => activeSession && rejectTools(activeSession.id, pending.map((toolCall) => toolCall.id), "")}>
                            <X size={10} /> {t(lang, "aiRejectAllTools")}
                          </button>
                        </div>
                      )}
                      {message.toolCalls.map((toolCall, toolIndex) => (
                        <ToolCallBlock
                          key={toolCall.id || toolIndex}
                          tc={toolCall}
                          result={message.toolResults?.find((item) => item.toolCallId === toolCall.id)}
                          onApprove={() => activeSession && executeToolsAndContinue(activeSession.id, [toolCall])}
                          onReject={(reason) => activeSession && rejectTools(activeSession.id, [toolCall.id], reason)}
                          lang={lang}
                          disabled={!targetConnected}
                          disabledHint={t(lang, "aiTargetDisconnected")}
                          targetLabel={targetLabel}
                          onOpenRunbooks={props.onOpenRunbooks && (query => props.onOpenRunbooks?.({ query, sessionId: boundTerminalSessionId }))}
                        />
                      ))}
                    </>
                  );
                })()}

                {message.role === "assistant" && message.content && !messageStreaming && (
                  <div className="ai-msg-actions">
                    <button
                      className="mini-btn ai-copy-btn"
                      onClick={() => {
                        writeClipboardText(message.content)
                          .then(() => propOnNotify(t(lang, "copiedToClipboard"), "success"))
                          .catch(() => propOnNotify(t(lang, "copyFailed"), "error"));
                      }}
                      title={t(lang, "copyContent")}
                    >
                      <Copy size={11} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {usage && usage.totalTokens > 0 && (
        <div className="ai-usage">
          <span>{t(lang, "aiTokenUsage")}: {usage.totalTokens.toLocaleString()}</span>
          {!!lastPromptTokens[activeSessionId] && <span title={t(lang, "aiLastPromptTokensHint")}>{t(lang, "aiLastPromptTokens")}: {lastPromptTokens[activeSessionId].toLocaleString()}</span>}
          <button className="text-[9px] opacity-60 hover:opacity-100" onClick={() => { ResetAiUsage(); setUsage(new types.AiTokenUsage()); }}>{t(lang, "aiResetUsage")}</button>
        </div>
      )}

      <div className="ai-input-row">
        <textarea
          ref={inputRef}
          className="ai-input"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={activeHasPendingTools ? t(lang, "aiResolveToolsFirst") : activeHasUncontinuedTools ? t(lang, "aiThinking") : t(lang, "aiInputPlaceholder")}
          rows={2}
          disabled={activeStreaming || activeHasUncontinuedTools}
        />
        {activeStreaming ? (
          <button className="ai-send-btn ai-stop-btn" onClick={cancelStreaming} title={t(lang, "aiStop")}><Square size={12} /></button>
        ) : (
          <button className="ai-send-btn" onClick={send} disabled={activeHasUncontinuedTools || !input.trim()}><Send size={14} /></button>
        )}
      </div>
      </>}
    </div>
  );
}
