import type { ReactNode } from "react";

/**
 * Dense data in columns (components/table.md): put `num mono` on number cells, and totals in `foot`.
 * The header sticks to the region that scrolls.
 */
export function Table({
  label,
  head,
  foot,
  children,
}: {
  label: string;
  head: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}) {
  return (
    <table className="table" aria-label={label}>
      <thead>
        <tr>{head}</tr>
      </thead>
      <tbody>{children}</tbody>
      {foot && (
        <tfoot>
          <tr>{foot}</tr>
        </tfoot>
      )}
    </table>
  );
}

/** A row's actions at its right end, shown on hover and focus. */
export function RowActions({ children }: { children: ReactNode }) {
  return (
    <td className="w-px">
      <div className="row-actions justify-end">{children}</div>
    </td>
  );
}
