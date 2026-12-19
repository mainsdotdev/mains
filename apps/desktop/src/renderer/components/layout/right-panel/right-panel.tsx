import { useLayoutConfig } from "@/hooks/use-layout-config";
import { usePanelAnimation } from "@/hooks/use-panel-animation";
import { Panel } from "./panel";

interface RightPanelProps {
  isOpen: boolean;
  width?: string;
}

export default function RightPanel({ isOpen, width = "0rem" }: RightPanelProps) {
  const { isVisible, isAnimatedIn } = usePanelAnimation(isOpen);
  const { rightPanelComponent } = useLayoutConfig();

  return (
    <Panel
      isVisible={isVisible}
      isAnimatedIn={isAnimatedIn}
      width={width}
      component={rightPanelComponent}
    />
  );
}
