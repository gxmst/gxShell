import { useLayoutEffect, useRef, useState } from "react";
import { types } from "../../../wailsjs/go/models";
import { t } from "../../i18n";
import { parseConnectionAddress, parsePort } from "../../utils/connectionAddress";

export type ConnectionErrors = Partial<Record<"host" | "port" | "username" | "password" | "privateKeyPath" | "cliAlias", string>>;

function combinedAddress(host: string) {
  return host.includes("@") || /^ssh:\/\//i.test(host) || /^[^:]+:[^:]*$/.test(host) || host.startsWith("[");
}

export function useConnectionDraft(initial: types.Profile, language: string, onChange: (patch: Partial<types.Profile>) => void) {
  const [draft, setDraft] = useState(() => new types.Profile(initial));
  // Preserve the exact text while editing. Clearing the port must not insert a
  // default into the middle of a replacement, or accept exponents as ports.
  const [portText, setPortText] = useState(() => String(initial.port));
  const [errors, setErrors] = useState<ConnectionErrors>({});
  const body = useRef<HTMLDivElement>(null);
  const focusPending = useRef(false);

  const update = (patch: Partial<types.Profile>) => {
    onChange(patch);
    setDraft(current => new types.Profile({ ...current, ...patch }));
    setErrors(current => {
      if (!Object.keys(current).length) return current;
      const next = { ...current };
      for (const key of Object.keys(next) as (keyof ConnectionErrors)[]) {
        if (key in patch) delete next[key];
      }
      if ("authType" in patch) {
        delete next.password;
        delete next.privateKeyPath;
      }
      if ("cliEnabled" in patch) delete next.cliAlias;
      return next;
    });
  };
  const changePort = (text: string) => {
    setPortText(text);
    update({ port: parsePort(text) });
  };

  const applyAddress = (text: string) => {
    const value = text.trim();
    if (!combinedAddress(value)) return;
    const shorthand = /^ssh:\/\//i.test(value) ? value.slice(6).replace(/\/$/, "") : value;
    const address = parseConnectionAddress(shorthand);
    if (!address) return;
    if (address.port !== undefined) setPortText(String(address.port));
    update(address);
    return address;
  };

  const validate = (action: "quick" | "test" | "save", profiles: types.Profile[] = []) => {
    const address = applyAddress(draft.host);
    const profile = address ? new types.Profile({ ...draft, ...address }) : draft;
    const next: ConnectionErrors = {};
    if (!profile.host.trim()) next.host = t(language, "hostRequired");
    else if (!address && combinedAddress(profile.host.trim())) next.host = t(language, "profileInvalidAddress");
    if (!Number.isInteger(profile.port) || profile.port < 1 || profile.port > 65535) next.port = t(language, "portRange");
    if (!profile.username.trim()) next.username = t(language, "usernameRequired");
    if (action === "quick" && profile.authType === "password" && !profile.password) next.password = t(language, "enterPassword");
    // A saved/imported profile can be completed later on a different machine.
    if (action !== "save" && profile.authType === "privateKey" && !profile.privateKeyPath?.trim()) {
      next.privateKeyPath = t(language, "privateKeyRequired");
    }
    if (action === "save" && profile.cliEnabled) {
      const alias = profile.cliAlias?.trim().toLowerCase();
      if (!alias) next.cliAlias = t(language, "cliAliasRequired");
      else if (profiles.some(p => p.id !== profile.id && p.cliEnabled && p.cliAlias?.trim().toLowerCase() === alias)) {
        next.cliAlias = t(language, "cliAliasDuplicate");
      }
    }
    const first = Object.keys(next)[0] as keyof ConnectionErrors | undefined;
    focusPending.current = !!first;
    setErrors(next);
    return { profile, invalid: first };
  };

  // Focus after the owning tab is visible, and bring the message below the
  // control into view too. Subsequent edits shouldn't move focus again.
  useLayoutEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;
    const field = body.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    field?.focus({ preventScroll: true });
    field?.closest(".field-label")?.scrollIntoView?.({ block: "nearest" });
  }, [errors]);

  return { body, draft, update, portText, changePort, applyAddress, validate, errors };
}
