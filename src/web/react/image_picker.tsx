// One picture chosen for a record, such as an exercise's drawing, as a square tile. Empty, the tile opens the file
// picker when clicked and takes a dropped file; with a picture, Choose another and Remove sit at its bottom centre,
// shown on hover or keyboard focus (always on a touch screen). The app reads, shrinks and keeps the file.

import { useRef, useState, type DragEvent } from "react";
import { AddPhotoIcon, CloseIcon, FolderOpenIcon, Icon } from "./icons.tsx";

interface ImagePickerProps {
  label: string;
  // The picture to show, such as a data: URL; "" for none.
  src: string;
  on_file: (file: File) => void;
  on_remove: () => void;
  // The files the picker offers; any picture when not given.
  accept?: string;
  // Greys the tile while a picked file is still being read.
  busy?: boolean;
}

export function ImagePicker({ label, src, on_file, on_remove, accept = "image/*", busy = false }: ImagePickerProps) {
  const picker = useRef<HTMLInputElement>(null);
  const [drop_over, set_drop_over] = useState(false);
  const choose = () => picker.current?.click();
  const take = (file: File | undefined) => {
    if (file && file.type.startsWith("image/")) on_file(file);
  };
  const drop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    set_drop_over(false);
    take(event.dataTransfer.files[0]);
  };
  const drag_over = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    set_drop_over(true);
  };

  const input = (
    <input
      ref={picker}
      type="file"
      accept={accept}
      hidden
      aria-label={`Choose a file for ${label.toLowerCase()}`}
      onChange={(event) => {
        take(event.currentTarget.files?.[0]);
        event.currentTarget.value = "";
      }}
    />
  );

  if (!src) {
    return (
      <>
        {input}
        <button
          type="button"
          className={drop_over ? "image-picker empty drop-over" : "image-picker empty"}
          aria-label={`Choose ${label.toLowerCase()}`}
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={choose}
          onDragOver={drag_over}
          onDragLeave={() => set_drop_over(false)}
          onDrop={drop}
        >
          <Icon icon={AddPhotoIcon} />
          <span>
            Choose a picture
            <br />
            or drop one here
          </span>
        </button>
      </>
    );
  }

  return (
    <div className="image-picker" aria-busy={busy || undefined} onDragOver={drag_over} onDragLeave={() => set_drop_over(false)} onDrop={drop}>
      {input}
      <img src={src} alt={label} />
      <div className="image-picker-actions">
        <button type="button" className="icon" aria-label={`Choose another ${label.toLowerCase()}`} title="Choose another" disabled={busy} onClick={choose}>
          <Icon icon={FolderOpenIcon} />
        </button>
        <button type="button" className="icon" aria-label={`Remove ${label.toLowerCase()}`} title="Remove" disabled={busy} onClick={on_remove}>
          <Icon icon={CloseIcon} />
        </button>
      </div>
    </div>
  );
}
