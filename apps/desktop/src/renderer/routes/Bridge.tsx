import { PageShell } from "@/components/layout/page-shell";
import BridgeSettings from "@/features/settings/components/bridge";

export default function BridgePage() {
  return (
    <PageShell bottomPadded className="max-w-360 px-6 pt-8 md:px-12 md:pt-10 xl:px-16">
      <BridgeSettings />
    </PageShell>
  );
}
