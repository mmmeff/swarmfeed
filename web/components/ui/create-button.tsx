import { Plus } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { UrlObject } from "node:url";

import { Button } from "@/components/ui/button.tsx";

interface CreateButtonBaseProps {
  readonly "data-testid"?: string;
  readonly label: string;
  readonly size?: "default" | "lg";
}

export type CreateButtonProps = CreateButtonBaseProps &
  (
    | {
        readonly href: Route | UrlObject;
        readonly onClick?: never;
        readonly onNavigate?: () => void;
      }
    | {
        readonly href?: never;
        readonly onClick: () => void;
      }
  );

export function CreateButton(props: CreateButtonProps) {
  const content = (
    <>
      <Plus aria-hidden="true" className="size-3.5" />
      <span>{props.label}</span>
    </>
  );

  if (props.href !== undefined) {
    return (
      <Button asChild className="gap-1.5" size={props.size ?? "default"}>
        <Link
          data-testid={props["data-testid"]}
          href={props.href}
          {...(props.onNavigate ? { onNavigate: props.onNavigate } : {})}
        >
          {content}
        </Link>
      </Button>
    );
  }

  return (
    <Button
      className="gap-1.5"
      data-testid={props["data-testid"]}
      onClick={props.onClick}
      size={props.size ?? "default"}
      type="button"
    >
      {content}
    </Button>
  );
}
