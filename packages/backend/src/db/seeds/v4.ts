import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { DatabaseInstance } from "../types";
import { seedCodeProvider } from "./seed-code-provider";

export async function run(db: DatabaseInstance): Promise<void> {
  seedCodeProvider(db, PROVIDER_IDS.opencode);
}
