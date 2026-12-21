import { createContext, useCallback, useContext, useState, type PropsWithChildren } from "react";
import { createPath, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useAppSelector } from "@/lib/redux/hooks";

type WorkspaceSelection = { workspaceId: string; tab?: string };
interface Visit {
  key: string;
  path: string;
  selection?: WorkspaceSelection;
}

interface AppHistory {
  backendId: string | null;
  visits: Visit[];
  index: number;
  restore?: WorkspaceSelection;
}

interface AppNavigation {
  back?: () => void;
  forward?: () => void;
  restore?: WorkspaceSelection;
  remember?: (selection: WorkspaceSelection, options?: { submitted: boolean }) => void;
}

const NavigationContext = createContext<AppNavigation>({});
export const useAppNavigation = () => useContext(NavigationContext);

/** The router owns traversal. Remember only visits made on this backend and
 * the Code selection that a workspace URL alone cannot identify. */
export function AppNavigationProvider({ children }: PropsWithChildren) {
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const location = useLocation();
  const action = useNavigationType();
  const navigate = useNavigate();
  const visit = { key: location.key, path: createPath(location) };
  const initial = { backendId, visits: [visit], index: 0 };
  const [history, setHistory] = useState<AppHistory>(initial);
  const { visits, index, restore } = history;
  const current = visits[index];

  if (backendId !== history.backendId) {
    setHistory(initial);
  } else if (current.key !== visit.key) {
    if (action === "PUSH") {
      // Chromium evicts old entries in long sessions. Never offer an unreachable step.
      const available = window.navigation?.currentEntry?.index ?? index + 1;
      const previous = visits.slice(Math.max(0, index + 1 - available), index + 1);
      setHistory({ backendId, visits: [...previous, visit], index: previous.length });
    } else if (action === "REPLACE") {
      const updated = visits.slice();
      updated[index] = visit;
      setHistory({ backendId, visits: updated, index });
    } else {
      const next = visits.findIndex((item) => item.key === visit.key);
      setHistory(next < 0 ? initial : { backendId, visits, index: next, restore: visits[next].selection });
    }
  }

  const remember = useCallback((selection: WorkspaceSelection, options?: { submitted: boolean }) => {
    // Selecting the next chat can update Redux before the router commits its
    // new key. Never overwrite an earlier visit with that incoming selection.
    if (current.selection && (!options?.submitted || current.selection.tab === selection.tab)) return;
    setHistory((previous) => {
      if (previous.visits[previous.index] !== current) return previous;
      const updated = previous.visits.slice();
      updated[previous.index] = { ...current, selection };
      return { ...previous, visits: updated };
    });
  }, [current]);

  function step(direction: -1 | 1) {
    for (let next = index + direction; visits[next]; next += direction) {
      const other = visits[next];
      const same = current.selection && other.selection
        ? other.selection.tab === current.selection.tab && other.selection.workspaceId === current.selection.workspaceId
        : other.path === current.path;
      if (!same) {
        return () => navigate(next - index);
      }
    }
    return undefined;
  }

  return <NavigationContext.Provider value={{ back: step(-1), forward: step(1), restore, remember }}>
    {children}
  </NavigationContext.Provider>;
}
