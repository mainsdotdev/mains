import { useId } from "react";
import { Caption, Checkbox, ErrorText, Input, Label, Select, Text } from "@/components/ui";
import {
  parseElicitationSchema,
  type ElicitationField,
  type ElicitationValues,
} from "@mains/contracts/mcp-elicitation";

export type { ElicitationField, ElicitationValues, BuildContentResult } from "@mains/contracts/mcp-elicitation";
export { buildElicitationContent, getElicitationDefaultValues } from "@mains/contracts/mcp-elicitation";

export function parseElicitationFields(schema?: Record<string, unknown>): ElicitationField[] {
  return parseElicitationSchema(schema).fields;
}

export function ElicitationForm({ fields, values, onChange, errors = {}, disabled }: {
  fields: ElicitationField[];
  values: ElicitationValues;
  onChange: (name: string, value: string | boolean | string[]) => void;
  errors?: Record<string, string>;
  disabled?: boolean;
}) {
  const formId = useId();
  if (fields.length === 0) return null;
  return (
    <div className="space-y-3 px-3.5 pb-3 sm:px-4">
      {fields.map((field, index) => {
        const id = `${formId}-${index}`;
        const error = Object.prototype.hasOwnProperty.call(errors, field.name) ? errors[field.name] : undefined;
        const descriptionId = field.description ? `${id}-description` : undefined;
        const errorId = error ? `${id}-error` : undefined;
        const feedback = {
          "aria-invalid": !!error,
          "aria-describedby": [descriptionId, errorId].filter(Boolean).join(" ") || undefined,
        };
        const value = values[field.name];
        const textValue = typeof value === "string" ? value : "";
        const selected = Array.isArray(value) ? value : [];
        const optionValues = field.enumValues ?? [];
        const FieldLabel = field.type === "multiEnum" ? "div" : "label";
        return (
          <div key={field.name} className="min-w-0">
            <FieldLabel id={`${id}-label`} htmlFor={field.type === "multiEnum" ? undefined : id} className="mb-1 flex items-baseline gap-1.5">
              <Label as="span" size="xs" tone="default">{field.label}</Label>
              {field.required && <Text as="span" size="xxs" tone="danger" aria-hidden>*</Text>}
            </FieldLabel>
            {field.description && <Caption id={descriptionId} tone="faint" className="mb-1 block">{field.description}</Caption>}
            {field.type === "boolean" ? (
              <Checkbox id={id} checked={value === true} {...feedback}
                onChange={(checked) => onChange(field.name, checked)} />
            ) : field.type === "multiEnum" ? (
              <div role="group" aria-labelledby={`${id}-label`} {...feedback} className="flex flex-wrap gap-x-4 gap-y-2">
                {optionValues.map((option, i) => (
                  <label key={option} className="flex cursor-pointer items-center gap-2">
                    <Checkbox checked={selected.includes(option)} onChange={(checked) => onChange(field.name,
                      checked ? [...selected, option] : selected.filter((value) => value !== option))} />
                    <Text as="span" size="xs" tone="secondary">{field.enumLabels?.[i] ?? option}</Text>
                  </label>
                ))}
              </div>
            ) : field.type === "enum" ? (
              <Select
                id={id}
                size="sm"
                disabled={disabled}
                aria-labelledby={`${id}-label`}
                {...feedback}
                placeholder="Select…"
                value={textValue}
                options={[
                  ...optionValues.map((option, i) => ({ value: option, label: field.enumLabels?.[i] ?? option })),
                  ...(textValue && !optionValues.includes("") ? [{ value: "", label: "Clear selection" }] : []),
                ]}
                onChange={(option) => onChange(field.name, option)}
              />
            ) : (
              <Input id={id} type={field.isSecret ? "password" : field.type === "number" ? "number" : "text"}
                autoComplete={field.isSecret ? "new-password" : undefined}
                min={field.minimum} max={field.maximum} step={field.type === "number" ? field.integer ? 1 : "any" : undefined}
                minLength={field.minLength} maxLength={field.maxLength}
                value={textValue}
                onChange={(event) => onChange(field.name, event.target.value)} {...feedback} />
            )}
            {error && (
              <ErrorText id={errorId} size="xs" role="alert" className="mt-1 wrap-break-word">
                {error}
              </ErrorText>
            )}
          </div>
        );
      })}
    </div>
  );
}
