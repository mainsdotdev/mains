import { useLocation, useNavigate } from "react-router-dom";
import type { TerminalSession } from "@mains/contracts/terminal";
import { Text, toast } from "@/components/ui";
import { ArrowUp, Trash } from "@/components/ui/icons";
import { useActiveSpace } from "@/hooks/use-active-space";
import { useStopTerminalMutation } from "@/lib/redux/api";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setSessionPanelOpen } from "@/lib/redux/slices/appSettingsSlice";
import { isWorkspaceRoute } from "@/lib/layout";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import {
  forgetTerminal,
  requestTerminal,
  terminalWorkspaceKey,
} from "@/lib/redux/slices/terminalSlice";
import { PanelItem } from "./panel-item";

function SessionServerPorts({ session, allowStop, onOpen }: {
  session: TerminalSession;
  allowStop: boolean;
  onOpen: (session: TerminalSession) => void;
}) {
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId ?? "local");
  const [stop, stopping] = useStopTerminalMutation();
  const workspaceName = session.workspaceName ?? session.workspaceId;

  const stopTerminal = async () => {
    try {
      await stop(session).unwrap();
      if (session.workspaceId) {
        dispatch(forgetTerminal({
          key: terminalWorkspaceKey(backendId, session.workspaceId),
          id: session.id,
        }));
      }
    } catch (error) {
      toast.error(typeof error === "string" ? error : "Could not stop server.");
    }
  };

  return session.servers?.map((server) => (
    <PanelItem
      key={`${server.pid}:${server.port}`}
      icon={
        <span className="flex size-3 items-center justify-center">
          <span className="size-2 rounded-full bg-success" />
        </span>
      }
      label={
        <span className="flex min-w-0 items-center justify-between gap-3">
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate">{server.command}</span>{" "}
            <span className="shrink-0 tabular-nums">:{server.port}</span>
          </span>{" "}
          <Text as="span" size="xs" tone="subtle" weight="normal" className="max-w-[40%] shrink-0 truncate">
            {workspaceName}
          </Text>
        </span>
      }
      title={`Open terminal: ${workspaceName}`}
      onClick={() => onOpen(session)}
      trailing={<ArrowUp aria-hidden className="size-3.5 rotate-90" />}
      hoverAction={allowStop ? {
        icon: <Trash className="size-3.5" />,
        title: `Stop terminal and its servers: ${workspaceName}`,
        onClick: () => void stopTerminal(),
        pending: stopping.isLoading,
      } : undefined}
    />
  ));
}

/** Verified listeners from managed terminals, including background workspaces. */
export function SessionServersSection({
  sessions,
  separated,
  allowStop,
}: {
  sessions: TerminalSession[];
  separated: boolean;
  allowStop: boolean;
}) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const backendId = useAppSelector((state) => state.backends.activeBackendId ?? "local");
  const currentWorkspace = useAppSelector(state => state.workspace.activeWorkspaceId);
  const { activeSpace, spaces } = useActiveSpace();

  const openTerminal = ({ id, workspaceId }: TerminalSession) => {
    if (!workspaceId) return;
    if (!activeSpace && !spaces.length) {
      toast.error("Set up an agent before opening a workspace terminal.");
      return;
    }
    // The workspace route supplies Code mode without changing agents.
    dispatch(requestTerminal({ key: terminalWorkspaceKey(backendId, workspaceId), id }));
    dispatch(setSessionPanelOpen(false));
    if (currentWorkspace !== workspaceId || !isWorkspaceRoute(pathname)) navigate(`${WORKSPACE_BASE_PATH}/${encodeURIComponent(workspaceId)}`);
  };

  const count = sessions.reduce((total, session) => total + (session.servers?.length ?? 0), 0);
  return (
    <section
      aria-labelledby="session-servers-heading"
      className={separated ? "mt-1 border-t border-primary-200/70 pt-1 dark:border-primary-800/70" : undefined}
    >
      <div className="flex items-center justify-between px-2 pb-1 pt-2">
        <Text id="session-servers-heading" as="h2" size="xs" tone="subtle" weight="medium">
          Running servers
        </Text>
        <Text as="span" size="xs" tone="faint" className="tabular-nums">
          {count}
        </Text>
      </div>
      {sessions.map((session) => (
        <SessionServerPorts key={session.id} session={session} allowStop={allowStop} onOpen={openTerminal} />
      ))}
    </section>
  );
}
