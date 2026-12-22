import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ContractActionDialog } from "./contract-action-dialog";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ContractActionDialog", () => {
  it("requires typing CANCEL for destructive cancellation", () => {
    const onConfirm = vi.fn();
    render(
      <ContractActionDialog
        contract={{ id: "c1", status: "active" }}
        action="cancel"
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel contract" }));
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", {
      name: "Cancel contract",
    });
    expect(confirm).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText(/Type CANCEL exactly/i), {
      target: { value: "CANCEL" },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("guards against double submission while the action is pending", async () => {
    const pending = deferred();
    const onConfirm = vi.fn(() => pending.promise);
    render(
      <ContractActionDialog
        contract={{ id: "c1", status: "active" }}
        action="pause"
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", {
      name: "Pause agreement",
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByText(/Submitting/i)).toBeInTheDocument();

    pending.resolve();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("keeps the dialog open and surfaces an error when the action rejects", async () => {
    const onConfirm = vi.fn(async () => {
      throw new Error("GraceExtensionCapExceeded");
    });
    render(
      <ContractActionDialog
        contract={{ id: "c1", status: "cancelled" }}
        action="finalize"
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Finalize grace period" }),
    );
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Finalize grace period" }),
    );

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "GraceExtensionCapExceeded",
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
