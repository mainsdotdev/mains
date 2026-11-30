import {
  forwardRef,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";

import { cn } from "../../lib/cn";

export type FormControlVariant = "default" | "bare";

const sharedControlClasses =
  "min-w-0 text-primary-900 dark:text-primary-100 placeholder:text-primary-500 dark:placeholder:text-primary-500 focus:outline-none transition disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:inset-ring-1 aria-[invalid=true]:inset-ring-danger";

// Bare controls let compact, inline, and embedded consumers supply the surface and layout.
const controlVariantClasses: Record<FormControlVariant, string> = {
  default: "w-full rounded-xl dark:bg-primary-950 bg-primary-50 px-3 py-2 text-sm",
  bare: "",
};

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
  variant?: FormControlVariant;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className = "",
      hasError,
      variant = "default",
      "aria-invalid": ariaInvalid,
      ...props
    },
    ref,
  ) => (
    <input
      ref={ref}
      aria-invalid={hasError ? true : ariaInvalid}
      className={cn(
        sharedControlClasses,
        controlVariantClasses[variant],
        className,
      )}
      {...props}
    />
  ),
);

Input.displayName = "Input";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  hasError?: boolean;
  variant?: FormControlVariant;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  (
    {
      className = "",
      hasError,
      variant = "default",
      "aria-invalid": ariaInvalid,
      ...props
    },
    ref,
  ) => (
    <textarea
      ref={ref}
      aria-invalid={hasError ? true : ariaInvalid}
      className={cn(
        sharedControlClasses,
        controlVariantClasses[variant],
        variant === "default" && "min-h-16 resize-y",
        className,
      )}
      {...props}
    />
  ),
);

Textarea.displayName = "Textarea";

export interface NativeSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  hasError?: boolean;
  variant?: FormControlVariant;
}

export const NativeSelect = forwardRef<HTMLSelectElement, NativeSelectProps>(
  (
    {
      className = "",
      hasError,
      variant = "default",
      children,
      "aria-invalid": ariaInvalid,
      ...props
    },
    ref,
  ) => (
    <select
      ref={ref}
      aria-invalid={hasError ? true : ariaInvalid}
      className={cn(
        sharedControlClasses,
        controlVariantClasses[variant],
        variant === "default" && "pr-8",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  ),
);

NativeSelect.displayName = "NativeSelect";
