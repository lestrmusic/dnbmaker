import { initialize, type ActivationContext } from "@ableton-extensions/sdk";

export function activate(context: ActivationContext): void {
  const api = initialize(context, "1.0.0");

  api.commands.registerCommand("template.ping", () => {
    console.log("Template extension is running!");
  });

  void api.ui.registerContextMenuAction(
    "ClipSlot",
    "Template Action",
    "template.ping",
  );
}
