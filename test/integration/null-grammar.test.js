const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("scrollmap with no grammar", () => {
  let editor, main;
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage(path.join(__dirname, "../..", "..", "marker"));
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.nullGrammar);
    main = (await lumine.packages.activatePackage(path.join(__dirname, "../.."))).mainModule;
  });
  afterEach(async () => {
    editor?.destroy();
    await lumine.packages.deactivatePackage("scrollmap");
  });

  it("removes the strip and subscriptions, then rebuilds for a grammar", () => {
    assert.equal(main.scrollmapForEditor(editor), undefined);
    const grammar = lumine.grammars.grammarForScopeName("text.plain");
    editor.setGrammar(grammar);
    const strip = main.scrollmapForEditor(editor);
    assert.notEqual(strip, undefined);
    editor.setGrammar(lumine.grammars.nullGrammar);
    assert.equal(main.scrollmapForEditor(editor), undefined);
    assert.equal(strip.element.isConnected, false);
    editor.setGrammar(grammar);
    assert.notEqual(main.scrollmapForEditor(editor), undefined);
    assert.notEqual(main.scrollmapForEditor(editor), strip);
  });

  for (const restoreDuringAttachment of [false, true])
    it(`does not publish an obsolete strip when a provider selects None during attachment (restore=${restoreDuringAttachment})`, () => {
      const marker = lumine.packages.getActivePackage("marker").mainModule;
      const grammar = lumine.grammars.grammarForScopeName("text.plain");
      let changed = false;
      const registration = marker.consumeMarkerLayer({
        name: "none-during-scrollmap-attachment",
        initialize(layer) {
          if (changed || layer.editor !== editor) return;
          changed = true;
          editor.setGrammar(lumine.grammars.nullGrammar);
          if (restoreDuringAttachment) editor.setGrammar(grammar);
        },
        getItems: () => [],
      });
      try {
        editor.setGrammar(grammar);
        assert.equal(changed, true);
        if (!restoreDuringAttachment) {
          assert.equal(main.scrollmapForEditor(editor), undefined);
          assert.equal(editor.element.querySelectorAll(".scrollmap").length, 0);
          editor.setGrammar(grammar);
        }
        assert.notEqual(main.scrollmapForEditor(editor), undefined);
        assert.equal(editor.element.querySelectorAll(".scrollmap").length, 1);
        editor.setGrammar(lumine.grammars.nullGrammar);
        assert.equal(main.scrollmapForEditor(editor), undefined);
        assert.equal(editor.element.querySelectorAll(".scrollmap").length, 0);
      } finally {
        registration.dispose();
      }
    });
});
