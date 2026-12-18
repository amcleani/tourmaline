import { appCommands, type AppActions } from "../src/commands/appCommands";
import { CommandRegistry, IDLE_CONTEXT, type CommandContext } from "../src/commands/registry";

// Which of the app's commands can run when (the actions themselves are App's).
describe("the app's commands", () => {
  const actions = new Proxy({} as AppActions, { get: () => vi.fn() });
  const enabled = (ctx: Partial<CommandContext>) => {
    const registry = new CommandRegistry(() => ({ ...IDLE_CONTEXT, hasDocument: true, tabCount: 1, ...ctx }));
    for (const command of appCommands(actions)) registry.register(command);
    return (id: string) => registry.isEnabled(id);
  };

  it("leave the arrows to scroll a paper without text in focus mode", () => {
    for (const id of ["focus.next", "focus.previous"]) {
      expect(enabled({})(id)).toBe(false);
      expect(enabled({ focusMode: true })(id)).toBe(true);
      expect(enabled({ focusMode: true, focusEmpty: true })(id)).toBe(false);
    }
  });
});
