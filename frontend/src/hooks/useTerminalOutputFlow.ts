import { useCallback, useEffect, useRef } from "react";
import { AcknowledgeTerminalOutput, ReplayTerminalOutput } from "../../wailsjs/go/app/App";

// The backend identifies the caller, so every parser releases its own credit.
export function useTerminalOutputFlow() {
  const pending = useRef(new Map<string, { offset: number; timer?: number; sending: boolean }>());
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    const queue = pending.current;
    return () => {
      live.current = false;
      for (const state of queue.values()) window.clearTimeout(state.timer);
      queue.clear();
    };
  }, []);

  return useCallback((id: string, offset: number) => {
    if (!live.current || !Number.isSafeInteger(offset) || offset <= 0) return;
    let state = pending.current.get(id);
    if (!state) {
      state = { offset, sending: false };
      pending.current.set(id, state);
    } else state.offset = Math.max(state.offset, offset);
    const entry = state;
    const send = () => {
      entry.timer = undefined;
      if (!live.current || pending.current.get(id) !== entry) return;
      entry.sending = true;
      const sent = entry.offset;
      let failed = false;
      void Promise.resolve().then(() => AcknowledgeTerminalOutput(id, sent)).catch(() => {
        failed = true;
      }).finally(() => {
        entry.sending = false;
        if (!live.current || pending.current.get(id) !== entry) return;
        if (failed || entry.offset > sent) {
          entry.timer = window.setTimeout(send, failed ? 250 : 16);
        } else pending.current.delete(id);
      });
    };
    if (!entry.sending && entry.timer === undefined) entry.timer = window.setTimeout(send, 16);
  }, []);
}

type OutputReceiver = (id: string, data: string, seq?: number, offset?: number) => void;
type Recovery = { timer?: number; ready: boolean; queued: Array<{ data: string; seq?: number; offset?: number }> };

// Hold live data until the unparsed suffix arrives. Applying replay first also
// recovers a missed prefix when a newer live event arrived before the request.
export function useTerminalOutputReplay(ids: readonly string[], output: OutputReceiver = () => {}) {
  const requested = useRef(new Map<string, Recovery>());
  const listed = useRef(new Set<string>());
  const receiver = useRef(output);
  receiver.current = output;
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    const queue = requested.current;
    return () => {
      live.current = false;
      for (const state of queue.values()) window.clearTimeout(state.timer);
      queue.clear();
    };
  }, []);
  const recover = useCallback((id: string) => {
    const existing = requested.current.get(id);
    if (existing) return existing;
    const state: Recovery = { ready: false, queued: [] };
    requested.current.set(id, state);
    const replay = () => {
      state.timer = undefined;
      if (!live.current || requested.current.get(id) !== state) return;
      void Promise.resolve().then(() => ReplayTerminalOutput(id)).then(chunks => {
        if (!live.current || requested.current.get(id) !== state) return;
        for (const chunk of chunks || []) receiver.current(id, chunk.data, undefined, chunk.outputOffset);
        for (const item of state.queued) receiver.current(id, item.data, item.seq, item.offset);
        state.queued = [];
        state.ready = true;
      }).catch(() => {
        if (live.current && requested.current.get(id) === state) state.timer = window.setTimeout(replay, 250);
      });
    };
    replay();
    return state;
  }, []);
  useEffect(() => {
    const current = new Set(ids);
    for (const id of listed.current) if (!current.has(id)) {
      window.clearTimeout(requested.current.get(id)?.timer);
      requested.current.delete(id);
    }
    listed.current = current;
    for (const id of ids) if (id) recover(id);
  }, [ids, recover]);
  return useCallback<OutputReceiver>((id, data, seq, offset) => {
    if (!live.current) return;
    if (offset === undefined) { receiver.current(id, data, seq); return; }
    const state = recover(id);
    if (state.ready) receiver.current(id, data, seq, offset);
    else state.queued.push({ data, seq, offset });
  }, [recover]);
}
