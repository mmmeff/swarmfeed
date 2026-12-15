import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils.ts";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-semibold whitespace-nowrap transition-colors duration-150 select-none disabled:pointer-events-none disabled:opacity-45 aria-disabled:cursor-default aria-disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground hover:bg-primary/85 active:bg-primary/70",
        outline:
          "text-neutral-950 shadow-[inset_0_0_0_1px_var(--color-neutral-300)] hover:bg-accent active:bg-neutral-200",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-neutral-200",
        ghost:
          "text-neutral-700 hover:bg-accent hover:text-accent-foreground active:bg-neutral-200",
        link: "text-neutral-700 underline decoration-neutral-400 hover:text-neutral-950 hover:decoration-neutral-950",
      },
      size: {
        default: "h-7 px-3 pointer-coarse:h-10",
        lg: "h-8 px-3.5 pointer-coarse:h-10",
        icon: "size-7 pointer-coarse:size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export function Button({
  asChild = false,
  className,
  size = "default",
  variant = "default",
  ...props
}: ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    readonly asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      className={cn(buttonVariants({ variant, size, className }))}
      data-size={size}
      data-slot="button"
      data-variant={variant}
      {...props}
    />
  );
}
