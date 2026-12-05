import { ASSISTANT_AVATAR_COLORS, ASSISTANT_AVATAR_SHAPES, isAssistantIntegrationId, type AssistantIntegrationId, type AssistantProfile, type CreateAssistant } from "./assistants";

export const MAX_MATE_PACKAGE_BYTES = 128 * 1024;

export interface MatePackage {
    format: "mains-mate";
    version: 1;
    profile: AssistantProfile;
    requiredIntegrations?: AssistantIntegrationId[];
}

export type ImportMatePackage = Pick<CreateAssistant, "accountId" | "teamId" | "spaceId" | "model" | "effort" | "access"> & {
    requestId: string;
    package: MatePackage;
};

function hasFields(value: unknown, fields: string[], optional: string[] = []): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value) &&
        fields.every(field => Object.prototype.hasOwnProperty.call(value, field)) && Object.keys(value).every(key => fields.includes(key) || optional.includes(key));
}

function profileText(value: unknown, label: string, max: number, allowEmpty = false): string {
    if (typeof value !== "string" || value.length > max || value.includes("\0") || (!allowEmpty && !value.trim())) {
        throw new Error(`The Mate package has an invalid ${label}.`);
    }
    return value.trim();
}

export function readMatePackage(value: unknown): MatePackage {
    if (!hasFields(value, ["format", "version", "profile"], ["requiredIntegrations"]) || value.format !== "mains-mate") {
        throw new Error("Choose a Mains Mate package.");
    }
    if (value.version !== 1) throw new Error("This Mate package version is unsupported.");
    const required = value.requiredIntegrations;
    if (required !== undefined && (!Array.isArray(required) || required.length > 100 || !required.every(isAssistantIntegrationId) || new Set(required).size !== required.length)) {
        throw new Error("The Mate package has invalid integration requirements.");
    }
    const profile = value.profile;
    if (!hasFields(profile, ["name", "description", "instructions", "avatar"]) || !hasFields(profile.avatar, ["shape", "color"])) {
        throw new Error("This Mate package has an invalid profile.");
    }
    const avatar = profile.avatar;
    const shape = ASSISTANT_AVATAR_SHAPES.find(shape => shape === avatar.shape);
    const color = ASSISTANT_AVATAR_COLORS.find(color => color === avatar.color);
    if (!shape || !color) throw new Error("This Mate package has an invalid avatar.");
    return {
        format: "mains-mate", version: 1,
        ...(required?.length && { requiredIntegrations: [...required].sort() }),
        profile: {
            name: profileText(profile.name, "name", 100),
            description: profileText(profile.description, "description", 1000, true),
            instructions: profileText(profile.instructions, "instructions", 16000),
            avatar: { shape, color },
        },
    };
}

export function makeMatePackage({ name, description, instructions, avatar: { shape, color } }: AssistantProfile, requiredIntegrations?: readonly AssistantIntegrationId[]): MatePackage {
    return readMatePackage({ format: "mains-mate", version: 1, profile: { name, description, instructions, avatar: { shape, color } }, requiredIntegrations });
}

export const PR_REVIEWER_PROFILE: AssistantProfile = {
    name: "PR Reviewer",
    description: "Reviews pull request diffs and reports actionable findings in Mains.",
    avatar: { shape: "specialist-developer", color: "mint" },
    instructions: [
        "Review the supplied pull request diff and description for correctness, regressions, and missing coverage for changed behavior.",
        "If given a GitHub pull request link and GitHub tools are available, use them to read the pull request, its diff, and relevant review comments.",
        "Start with a one-sentence outcome. List actionable findings by impact and include a repository-relative file and line reference for each one.",
        "Explain the impact briefly. State when the diff is partial or when you found no actionable issues. Return the review in Mains.",
    ].join("\n"),
};
