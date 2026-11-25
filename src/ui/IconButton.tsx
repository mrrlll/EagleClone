import type { ComponentProps } from "react";
import { Icon } from "./Icon";

type Props = Omit<ComponentProps<"button">, "children" | "aria-label"> & {
  icon: ComponentProps<typeof Icon>["name"];
  label: string;
};

export function IconButton({ icon, label, title = label, ...button }: Props) {
  return (
    <button {...button} aria-label={label} title={title}>
      <Icon name={icon} />
    </button>
  );
}
