import { useLayoutEffect, useRef, useState } from "react";
import { getTransport, onTransportChange } from "@/lib/transport";
import type { NativeCommandMenuSnapshot } from "../../../shared/native-command-menu";
import { getCommandMenuOpen } from "./command-menu-bridge";

export interface CommandMenuQuery {
  text: string;
  revision: number;
}

let nextSession = 0;

interface Presentation {
  session: number;
  submitted: NativeCommandMenuSnapshot | null;
  publish?: (snapshot: NativeCommandMenuSnapshot) => void;
}

export function useNativeCommandMenu({
  enabled, open, snapshot, actions, itemActions, onQuery, close, getLogo,
}: {
  enabled: boolean;
  open: boolean;
  snapshot: NativeCommandMenuSnapshot;
  actions: ReadonlyMap<string, () => unknown>;
  itemActions?: ReadonlyMap<string, ReadonlyMap<string, () => unknown>>;
  onQuery: (query: CommandMenuQuery) => void;
  close: () => void;
  getLogo: () => Promise<string | undefined>;
}) {
  const api = enabled ? window.api?.app?.commandMenu : undefined;
  const [fallback, setFallback] = useState(false);
  if (!open && fallback) setFallback(false);
  const presentation = useRef<Presentation | null>(null);
  const model = useRef({ snapshot, actions, itemActions });
  useLayoutEffect(() => { model.current = { snapshot, actions, itemActions }; }, [snapshot, actions, itemActions]);

  useLayoutEffect(() => {
    if (!open || !api) return;
    const owned: Presentation = { session: ++nextSession, submitted: null };
    const { session } = owned;
    const transport = getTransport();
    presentation.current = owned;
    let revision = 0;
    let requested = false;
    const isCurrent = () =>
      presentation.current === owned && getCommandMenuOpen() && getTransport() === transport;
    const unbind = api.onEvent(event => {
      if (!isCurrent() || event.session !== session) return;
      if (event.kind === "query") {
        revision = event.revision;
        onQuery({ text: event.text, revision });
      } else if (event.kind === "select" || event.kind === "action") {
        const currentQuery = revision === event.revision && model.current.snapshot.revision === event.revision;
        if (event.kind === "select") {
          close();
          if (currentQuery) void model.current.actions.get(event.id)?.();
        } else {
          if (event.dismiss) close();
          if (currentQuery) void model.current.itemActions?.get(event.id)?.get(event.actionId)?.();
        }
      } else close();
    });
    const stopObservingTransport = onTransportChange(close);
    const sendClose = () => {
      if (!requested) return;
      requested = false;
      void api.present({ kind: "close", session }).catch(() => {});
    };
    const publish = (next: NativeCommandMenuSnapshot) => {
      if (!isCurrent() || owned.submitted === next) return;
      owned.submitted = next;
      void api.present({ kind: "update", session, snapshot: next }).then(result => {
        if (!result.success && isCurrent()) fail(result.error);
      }).catch(fail);
    };
    const fail = (error: unknown) => {
      if (!isCurrent()) return;
      console.warn("Native search panel unavailable", error);
      presentation.current = null;
      sendClose();
      setFallback(true);
    };
    owned.publish = publish;
    void getLogo().then(async logo => {
      if (!isCurrent()) return;
      requested = true;
      const initial = model.current.snapshot;
      owned.submitted = initial;
      const result = await api.present({ kind: "open", session, snapshot: initial, logo });
      if (result.success && result.data) publish(model.current.snapshot);
      else fail(result.success ? "Unable to show panel" : result.error);
    }).catch(fail);
    return () => {
      if (presentation.current === owned) presentation.current = null;
      unbind();
      stopObservingTransport();
      sendClose();
    };
  }, [api, close, getLogo, onQuery, open]);

  useLayoutEffect(() => {
    const owned = presentation.current;
    if (owned?.submitted) owned.publish?.(snapshot);
  }, [snapshot]);

  return open && (!api || fallback);
}
