/**
 * A stand-in for `@swamp-club/ui` in tests.
 *
 * The real kit is served by the dashboard at runtime and has no JS in
 * `node_modules`, so a bun test cannot import it. These stubs keep the same
 * element structure — a Card with a header and content — which is all the
 * layout tests need to assert against.
 */
import type { ReactNode } from "react";

type Props = { children?: ReactNode; className?: string; [key: string]: unknown };

const wrap = (tag: string) =>
  ({ children, className }: Props) => (
    <div data-ui={tag} className={className}>{children}</div>
  );

export const Card = wrap("card");
export const CardHeader = wrap("card-header");
export const CardContent = wrap("card-content");
export const CardTitle = wrap("card-title");
export const Button = wrap("button");
export const Badge = wrap("badge");
export const Toaster = () => null;
export const TooltipProvider = wrap("tooltip-provider");
export const toast = { success: () => {}, error: () => {} };
