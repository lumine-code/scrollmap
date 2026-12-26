const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("scrollmap marker registry ownership", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let mainModule, markerPackage, editor, editorElement, providers, registries;

  async function flush() {
    for (let turn = 0; turn < 8; turn++) await Promise.resolve();
  }

  function createRegistry() {
    const markerMain = markerPackage.mainModule;
    const registry = new markerMain.registry.constructor();
    const service = {
      ...markerMain.provideMarkerRegistry(),
      attach: (target) => registry.attach(target),
      providers: () => [...registry.providers.values()],
      onDidChangeItems: (callback) => registry.onDidChangeItems(callback),
      onDidChangeLayers: (callback) => registry.onDidChangeLayers(callback),
    };
    registries.push(registry);
    return { registry, service };
  }

  async function provide(service) {
    const provider = lumine.packages.serviceHub.provide("marker.registry", "1.0.0", service);
    providers.push(provider);
    await flush();
    return provider;
  }

  beforeEach(async () => {
    const workspaceElement = lumine.views.getView(lumine.workspace);
    workspaceElement.style.width = "800px";
    workspaceElement.style.height = "600px";
    globalThis.attachToDOM(workspaceElement);
    editor = await lumine.workspace.open();
    editor.setText(Array(100).fill("registry ownership").join("\n"));
    editorElement = lumine.views.getView(editor);
    await conditionPromise(() => editorElement.querySelector(".vertical-scrollbar"));
    markerPackage = await lumine.packages.activatePackage("marker");
    mainModule = (await lumine.packages.activatePackage("scrollmap")).mainModule;
    mainModule.consumer.dispose();
    providers = [];
    registries = [];
  });

  afterEach(async () => {
    for (const provider of providers) provider.dispose();
    if (lumine.packages.isPackageActive("scrollmap")) {
      await lumine.packages.deactivatePackage("scrollmap");
    }
    for (const registry of registries) registry.destroy();
  });

  it("retains a newer strip when the previous registry provider retires", async () => {
    const older = createRegistry();
    const oldProvider = await provide(older.service);
    const oldStrip = mainModule.scrollmapForEditor(editor);
    const newer = createRegistry();
    await provide(newer.service);
    const currentStrip = mainModule.scrollmapForEditor(editor);
    assert.notEqual(currentStrip, oldStrip);

    oldProvider.dispose();

    assert.equal(oldStrip.destroyed, true);
    assert.equal(mainModule.scrollmapForEditor(editor), currentStrip);
    assert.equal(currentStrip.destroyed, false);
    assert.equal(editorElement.contains(currentStrip.element), true);
    assert.equal(older.registry.sets.has(editor), false);
    assert.equal(newer.registry.sets.get(editor).refs, 1);
  });

  it("preserves hidden visibility when a registry disappears and reconnects", async () => {
    const older = createRegistry();
    const first = await provide(older.service);
    lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "scrollmap:toggle");
    assert.equal(mainModule.scrollmapForEditor(editor).element.hidden, true);
    first.dispose();
    const newer = createRegistry();
    await provide(newer.service);
    assert.equal(mainModule.scrollmapForEditor(editor).element.hidden, true);
    lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "scrollmap:toggle");
    assert.equal(mainModule.scrollmapForEditor(editor).element.hidden, false);
  });

  it("shares a registry's strip and refcount until its last service edge disappears", async () => {
    const { registry, service } = createRegistry();
    const externalHandle = service.attach(editor);
    const first = await provide(service);
    const strip = mainModule.scrollmapForEditor(editor);
    const second = await provide(service);
    assert.equal(mainModule.scrollmapForEditor(editor), strip);
    assert.equal(registry.sets.get(editor).refs, 2);
    first.dispose();
    assert.equal(strip.destroyed, false);
    assert.equal(mainModule.scrollmapForEditor(editor), strip);
    assert.equal(registry.sets.get(editor).refs, 2);

    second.dispose();
    assert.equal(strip.destroyed, true);
    assert.equal(registry.destroyed, false);
    assert.equal(registry.sets.get(editor).refs, 1);
    externalHandle.dispose();
    assert.equal(registry.sets.has(editor), false);
  });

  it("routes each registry's marker events to the strips that own its handles", async (t) => {
    const older = createRegistry();
    await provide(older.service);
    const oldStrip = mainModule.scrollmapForEditor(editor);
    const newer = createRegistry();
    await provide(newer.service);
    const currentStrip = mainModule.scrollmapForEditor(editor);
    t.mock.method(oldStrip, "updateView", () => {});
    t.mock.method(currentStrip, "updateView", () => {});

    older.registry.emitItemsChanged({ editor });
    assert.equal(oldStrip.updateView.mock.callCount(), 1);
    assert.equal(currentStrip.updateView.mock.callCount(), 0);
    newer.registry.emitItemsChanged({ editor });
    assert.equal(currentStrip.updateView.mock.callCount(), 1);
  });

  it("disposes its editor destroy listener when a registry retires before the editor", async (t) => {
    const subscriptions = [];
    const subscribe = editor.onDidDestroy.bind(editor);
    t.mock.method(editor, "onDidDestroy", (callback) => {
      const subscription = subscribe(callback);
      t.mock.method(subscription, "dispose");
      subscriptions.push(subscription);
      return subscription;
    });
    const { service } = createRegistry();
    const provider = await provide(service);
    const ownerSubscription = subscriptions.at(-1);
    provider.dispose();
    assert.equal(editor.isDestroyed(), false);
    assert.equal(ownerSubscription.dispose.mock.callCount(), 1);
  });

  it("restores an older live registry lookup when the newer provider retires first", async () => {
    const older = createRegistry();
    await provide(older.service);
    const oldStrip = mainModule.scrollmapForEditor(editor);
    const newer = createRegistry();
    const newestProvider = await provide(newer.service);
    const latestStrip = mainModule.scrollmapForEditor(editor);
    newestProvider.dispose();
    assert.equal(latestStrip.destroyed, true);
    assert.equal(mainModule.scrollmapForEditor(editor), oldStrip);
    assert.equal(oldStrip.destroyed, false);
    assert.equal(mainModule.registry, older.service);
    assert.equal(older.registry.sets.get(editor).refs, 1);
  });

  it("releases every strip once when the editor is destroyed before providers", async (t) => {
    const older = createRegistry();
    await provide(older.service);
    const oldStrip = mainModule.scrollmapForEditor(editor);
    const newer = createRegistry();
    await provide(newer.service);
    const currentStrip = mainModule.scrollmapForEditor(editor);
    t.mock.method(oldStrip, "destroy");
    t.mock.method(currentStrip, "destroy");

    editor.destroy();
    for (const provider of providers) provider.dispose();
    assert.equal(oldStrip.destroy.mock.callCount(), 1);
    assert.equal(currentStrip.destroy.mock.callCount(), 1);
    assert.equal(older.registry.sets.has(editor), false);
    assert.equal(newer.registry.sets.has(editor), false);
    assert.equal(mainModule.scrollmapForEditor(editor), undefined);
  });

  it("keeps each pending registry's canvas constructor when providers arrive in one turn", async () => {
    const older = createRegistry();
    const newer = createRegistry();
    const oldCanvases = [];
    const newCanvases = [];
    const MarkerCanvas = older.service.MarkerCanvas;
    older.service.MarkerCanvas = class extends MarkerCanvas {
      constructor(options) {
        super(options);
        oldCanvases.push(this);
      }
    };
    newer.service.MarkerCanvas = class extends MarkerCanvas {
      constructor(options) {
        super(options);
        newCanvases.push(this);
      }
    };
    const oldProvider = lumine.packages.serviceHub.provide(
      "marker.registry",
      "1.0.0",
      older.service,
    );
    providers.push(oldProvider);
    providers.push(lumine.packages.serviceHub.provide("marker.registry", "1.0.0", newer.service));
    await flush();
    assert.equal(oldCanvases.length, 1);
    assert.equal(newCanvases.length, 1);
    oldProvider.dispose();
    assert.equal(oldCanvases[0]?.element.isConnected, false);
    assert.equal(newCanvases[0]?.element.isConnected, true);
  });

  it("ignores an old attachment frame when the editor reconnects and refreshes the new one", async (t) => {
    const callbacks = [];
    let frame = 0;
    t.mock.method(window, "requestAnimationFrame", (callback) => {
      callbacks.push(callback);
      return --frame;
    });
    t.mock.method(window, "cancelAnimationFrame", () => {});
    const { service } = createRegistry();
    await provide(service);
    const strip = mainModule.scrollmapForEditor(editor);
    const update = t.mock.method(strip, "update", () => {});
    const staleFrames = callbacks.splice(0);
    assert.ok(staleFrames.length > 0);

    const parent = editorElement.parentNode;
    const next = editorElement.nextSibling;
    editorElement.remove();
    parent.insertBefore(editorElement, next);
    assert.equal(update.mock.callCount(), 1);
    update.mock.resetCalls();
    const currentFrames = callbacks.splice(0);
    for (const callback of staleFrames) callback(0);
    assert.equal(update.mock.callCount(), 0);
    for (const callback of currentFrames) callback(1);
    assert.equal(update.mock.callCount(), 1);
  });

  it("cancels pending attachment frames and makes already queued callbacks inert", async (t) => {
    const callbacks = [];
    let frame = 0;
    t.mock.method(window, "requestAnimationFrame", (callback) => {
      callbacks.push(callback);
      return ++frame;
    });
    t.mock.method(window, "cancelAnimationFrame");
    const { service } = createRegistry();
    const provider = await provide(service);
    const strip = mainModule.scrollmapForEditor(editor);
    t.mock.method(strip, "update");
    provider.dispose();
    for (const callback of callbacks.slice()) callback(0);
    assert.ok(window.cancelAnimationFrame.mock.callCount() >= 1);
    assert.equal(strip.update.mock.callCount(), 0);
  });
});
