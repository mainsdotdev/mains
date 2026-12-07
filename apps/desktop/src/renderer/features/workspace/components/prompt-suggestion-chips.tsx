import { LazyMotion, m, domAnimation, MotionConfig } from "motion/react";
import { Button, Text } from "@/components/ui";
import { Edit } from "@/components/ui/icons";
import { getProviderVariantById } from "@/lib/provider-variants";

export interface PromptSuggestion {
  /** Sent on click. */
  prompt: string;
  /** Shown on the chip when the provider gave a short form for it. */
  label?: string;
}

interface PromptSuggestionChipsProps {
  suggestions: PromptSuggestion[];
  providerId?: string;
  mateBubble?: boolean;
  onSelect: (suggestion: string) => void;
  onEdit?: (suggestion: string) => void;
  shortcutLabel?: string;
  disabled?: boolean;
}

export function PromptSuggestionChips({
  suggestions,
  providerId,
  mateBubble = false,
  onSelect,
  onEdit,
  shortcutLabel,
  disabled,
}: PromptSuggestionChipsProps) {
  if (suggestions.length === 0) return null;

  const providerTint = providerId && getProviderVariantById(providerId)?.userBubbleTintClassName;
  const bubbleClassName = mateBubble
    ? "bg-mate-user-bubble"
    : providerTint
      ? `bg-provider-user-bubble ${providerTint}`
      : "bg-primary-50 hover:bg-primary-100 dark:bg-primary-900 dark:hover:bg-primary-900";

  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user">
        <div className="flex w-full flex-col items-end gap-1 py-2">
          {suggestions.map((suggestion, index) => (
            <m.div
              key={`${suggestion.prompt}-${index}`}
              initial={{ opacity: 0, transform: "translateY(8px)" }}
              animate={{ opacity: 1, transform: "translateY(0px)" }}
              transition={{ duration: 0.25, ease: "easeOut", delay: index * 0.05 }}
              className="flex w-full items-center justify-end gap-1.5"
            >
              {onEdit && (
                <Button
                  variant="icon"
                  aria-label="Edit follow-up suggestion"
                  tooltip="Edit suggestion in composer"
                  onClick={() => onEdit(suggestion.prompt)}
                >
                  <Edit aria-hidden="true" />
                </Button>
              )}
              <Button
                variant="bare"
                onClick={() => onSelect(suggestion.prompt)}
                disabled={disabled}
                title={suggestion.label ? suggestion.prompt : onEdit ? "Use follow-up suggestion" : undefined}
                className={`shooting-star-border min-w-0 max-w-[80%] rounded-2xl text-left ${bubbleClassName}`}
              >
                <span className="spark" aria-hidden="true" />
                <span className="spark-backdrop" aria-hidden="true" />
                <Text as="span" size="sm" tone={mateBubble ? "inherit" : "default"} className="relative z-10 block wrap-anywhere px-4 py-2.5">
                  {suggestion.label || suggestion.prompt}
                </Text>
              </Button>
            </m.div>
          ))}
          <m.span
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3, ease: "easeOut" }}
            className={`mr-1 inline-flex items-center gap-1.5 text-xxs tracking-tight text-primary-600 dark:text-primary-400 ${shortcutLabel ? "" : "-mt-2"}`}
          >
            <span>follow-up</span>
            {shortcutLabel && (
              <kbd className="rounded-md bg-primary-950/5 px-1.5 py-px font-sans dark:bg-primary/10 dark:text-primary-300">
                {shortcutLabel}
              </kbd>
            )}
          </m.span>
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
