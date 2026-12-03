import { Button, toast } from "@/components/ui";
import { ChevronUp } from "@/components/ui/icons";
import { getProviderVariantById } from "@/lib/provider-variants";
import { useGetRunByIdQuery } from "@/lib/redux/api/runsApi";
import { getTransport } from "@/lib/transport";
import { useJumpToRun } from "../hooks/use-jump-to-run";

export function RunHandoffSource({ runId }: { runId: string }) {
  const { currentData: sourceRun, refetch } = useGetRunByIdQuery(runId);
  const provider = sourceRun && getProviderVariantById(sourceRun.providerId);
  const ProviderIcon = provider?.accentIcon ?? provider?.icon;
  const jumpToRun = useJumpToRun();
  const open = async () => {
    const transport = getTransport();
    try {
      const run = await refetch().unwrap();
      if (getTransport() !== transport) return;
      if (!run || run.isArchived) {
        toast.error("The source chat is no longer available.");
        return;
      }
      await jumpToRun(run);
    } catch {
      if (getTransport() === transport) toast.error("Could not open the source chat.");
    }
  };
  return <Button variant="secondary" className="gap-1.5" aria-label={provider ? `Handoff from ${provider.label}` : "Handoff"} onClick={() => void open()}>
    {provider && ProviderIcon ? <>
      <span>Handoff from</span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className={provider.accentClassName}>
          <ProviderIcon className="size-3.5" />
        </span>
        <span>{provider.label}</span>
      </span>
    </> : "Handoff"}
    <ChevronUp className="size-3.5 rotate-90" aria-hidden="true" />
  </Button>;
}
