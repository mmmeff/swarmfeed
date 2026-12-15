import type { Infer } from "convex/values";
import { ExternalLink, X } from "lucide-react";
import Image from "next/image";
import { useRef, useState } from "react";
import type { imageView } from "../../../shared/media.ts";
import { Button } from "@/components/ui/button.tsx";

export type MediaImage = Infer<typeof imageView>;

export function ImageGallery({ images }: { images: readonly MediaImage[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<MediaImage>();

  if (images.length === 0) return null;

  return (
    <>
      <div className="image-gallery" data-count={images.length}>
        {images.map((image) => (
          <button
            type="button"
            className="image-tile"
            key={image.storageId}
            aria-label={`View ${image.name}`}
            aria-haspopup="dialog"
            onClick={() => {
              setSelected(image);

              dialog.current?.showModal();
            }}
          >
            <Image
              fill
              unoptimized
              src={image.url}
              alt={image.name}
              loading="lazy"
              decoding="async"
            />
          </button>
        ))}
      </div>
      <dialog
        ref={dialog}
        className="image-lightbox"
        aria-label={selected?.name ?? "Image preview"}
        onClose={() => setSelected(undefined)}
        closedby="any"
      >
        <figure>
          {selected && (
            <div className="lightbox-image">
              <Image
                src={selected.url}
                alt={selected.name}
                fill
                unoptimized
                loading="eager"
              />
            </div>
          )}
          <figcaption>
            <span>{selected?.name}</span>
            {selected && (
              <Button asChild variant="ghost" size="icon">
                <a
                  href={selected.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open image in new tab"
                  title="Open image in new tab"
                >
                  <ExternalLink />
                </a>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close image"
              onClick={() => dialog.current?.close()}
            >
              <X />
            </Button>
          </figcaption>
        </figure>
      </dialog>
    </>
  );
}
