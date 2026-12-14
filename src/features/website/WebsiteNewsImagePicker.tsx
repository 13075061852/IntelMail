import type { ReactNode } from "react";
import { websiteImageMimeTypes } from "../../../shared/website/admin";

export function WebsiteNewsImagePicker({
  label,
  className,
  disabled,
  onFile,
  children,
}: {
  label: string;
  className: string;
  disabled: boolean;
  onFile: (file: File) => void;
  children: ReactNode;
}) {
  return (
    <label
      className={`website-news-image-picker ${className}`}
      title={label}
      data-disabled={disabled}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      }}
      onDrop={(event) => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (!disabled && file) onFile(file);
      }}
    >
      {children}
      <input
        type="file"
        aria-label={label}
        accept={websiteImageMimeTypes.join(",")}
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}
