import { useRef, type ChangeEvent } from "react";
import { ACCOUNT_AVATAR_ACCEPT, ACCOUNT_AVATAR_MAX_BYTES } from "@mains/contracts/account-avatar";
import { Button, Input, toast } from "@/components/ui";
import { Upload } from "@/components/ui/icons";

export interface AvatarUpload {
  name: string;
  dataUrl: string;
  base64: string;
}

interface AvatarUploadButtonProps {
  variant?: "secondary" | "bare";
  disabled: boolean;
  onReadingChange: (reading: boolean) => void;
  onSelect: (upload: AvatarUpload) => void;
}

export function AvatarUploadButton({ variant = "secondary", disabled, onReadingChange, onSelect }: AvatarUploadButtonProps) {
  const fileRef = useRef<HTMLInputElement>(null);

  function selectImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || disabled) return;
    if (!file.size || file.size > ACCOUNT_AVATAR_MAX_BYTES || !/\.(?:png|jpe?g)$/i.test(file.name)) {
      toast.error("Choose a PNG or JPEG image up to 8 MB.");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      onSelect({ name: file.name, dataUrl, base64: dataUrl.split(",", 2)[1] });
    };
    reader.onerror = () => toast.error("Couldn’t read that image.");
    reader.onloadend = () => onReadingChange(false);
    onReadingChange(true);
    reader.readAsDataURL(file);
  }

  return (
    <>
      <Input
        ref={fileRef}
        variant="bare"
        type="file"
        accept={ACCOUNT_AVATAR_ACCEPT}
        aria-label="Choose image file"
        className="hidden"
        disabled={disabled}
        onChange={selectImage}
      />
      <Button
        variant={variant}
        className={variant === "bare"
          ? "grid size-8 shrink-0 place-items-center rounded-xl text-primary-600 dark:text-primary-400 enabled:hover:text-primary-800 dark:enabled:hover:text-primary-200 transition-colors"
          : "size-9 shrink-0 p-0"}
        aria-label="Upload profile picture"
        tooltip="Upload profile picture"
        disabled={disabled}
        onClick={() => fileRef.current?.click()}
      >
        <Upload className="size-5" aria-hidden />
      </Button>
    </>
  );
}
