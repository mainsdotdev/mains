import { Button } from "@/components/ui";
import { isAssistantRobotShape, type AssistantAvatar as Avatar } from "@mains/contracts/assistants";
import { avatarDescription, type AssistantAvatarState } from "../lib/assistant-avatar-activity";
import { AssistantAvatar } from "./assistant-avatar";
import { AssistantRobotPreview } from "./assistant-robot-avatar";
import { cn } from "@/lib/cn";

const sizeClasses = {
  sm: "size-8 rounded-xl text-sm",
  lg: "mx-auto mb-4 size-12 rounded-2xl text-xl",
  xl: "size-15 rounded-xl text-base",
};

export function AssistantMonogram({ name, avatar, working = false, robotState, size = "sm", welcome = false, onClick }: {
  name: string;
  avatar?: Avatar;
  providerId: string;
  working?: boolean;
  robotState?: AssistantAvatarState;
  size?: keyof typeof sizeClasses;
  welcome?: boolean;
  onClick?(): void;
}) {
  const shape = avatar?.shape;
  const image = welcome && isAssistantRobotShape(shape)
    ? <AssistantRobotPreview shape={shape} state={robotState} presentation="welcome" className="size-full" />
    : <AssistantAvatar avatar={avatar} working={working} robotState={robotState} seed={name} className="size-full" />;
  const classes = cn("flex shrink-0 items-center justify-center font-medium text-primary-900 dark:text-primary-100", sizeClasses[size]);
  if (!onClick) return <div className={classes}>{image}</div>;
  return (
    <Button variant="bare" aria-label={`About ${name}`} aria-description={robotState && avatarDescription[robotState]} tooltip="Mate information" onClick={onClick}
      className={cn(classes, "focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent")}>
      {image}
    </Button>
  );
}
