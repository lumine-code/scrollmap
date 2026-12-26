const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("scrollbar maps in editor windows", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("marker");
    await lumine.packages.activatePackage("scrollmap");
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("scrollmap");
    await lumine.workspace.discardEditorWindows();
  });
  it("retains its projection and schedules paints in the adopted editor document", async (t) => {
    const editor = await lumine.workspace.open();
    editor.setText("row\n".repeat(100));
    const main = lumine.packages.getActivePackage("scrollmap").mainModule;
    await conditionPromise(() => !!main.scrollmapForEditor(editor));
    const strip = main.scrollmapForEditor(editor);
    strip.setVisible(true);
    const extra = await lumine.workspace.detachItem(editor);
    assert.equal(main.scrollmapForEditor(editor), strip);
    assert.equal(strip.element.ownerDocument, extra.getDocument());
    assert.equal(strip.domWindow, extra.getDocument().defaultView);
    await conditionPromise(() => !strip.pendingUpdate);
    const frame = t.mock.method(lumine.views, "readDocument");
    strip.updateView();
    assert.ok(frame.mock.callCount() > 0);
    await lumine.workspace.attachWindow(extra);
    assert.equal(strip.domWindow, window);
  });
});
