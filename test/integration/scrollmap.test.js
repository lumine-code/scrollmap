const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const MARKER_PATH = path.join(__dirname, "../..", "..", "marker");
const SCROLLMAP_PATH = path.join(__dirname, "../..");

describe("scrollmap", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let workspaceElement, specStyle, styleSheets, markerMain;
  const readbackCanvases = new WeakMap();

  // Wait for layout and paint before reading the strip.
  function waitFor(condition, { frames = 600 } = {}) {
    return new Promise((resolve, reject) => {
      let count = 0;
      const check = () => {
        let value;
        try {
          value = condition();
        } catch {
          value = null;
        }
        if (value) {
          resolve(value);
        } else if (++count > frames) {
          reject(new Error("Timed out waiting for condition"));
        } else {
          requestAnimationFrame(check);
        }
      };
      check();
    });
  }

  // The strip draws layers the marker hub computes, so the specs run against
  // the real hub package from the sibling workspace checkout.
  async function activate() {
    // The hub ships a built-in cursors layer, and it draws on the same canvas
    // these specs read back. They assert what one layer under test paints, so
    // it is turned off rather than subtracted from every readback.
    lumine.config.set("marker.cursors.enabled", false);
    const markerPack = await lumine.packages.activatePackage(MARKER_PATH);
    markerMain = markerPack.mainModule;
    const pack = await lumine.packages.activatePackage(SCROLLMAP_PATH);
    return pack.mainModule;
  }

  // Markers are drawn centered on the map, so the middle of the canvas is where
  // the color of a marker spanning the whole height lands.
  function readbackContext(canvas) {
    let readback = readbackCanvases.get(canvas);
    if (!readback) {
      const readbackCanvas = document.createElement("canvas");
      readback = {
        canvas: readbackCanvas,
        context: readbackCanvas.getContext("2d", { willReadFrequently: true }),
      };
      readbackCanvases.set(canvas, readback);
    }

    if (readback.canvas.width !== canvas.width || readback.canvas.height !== canvas.height) {
      readback.canvas.width = canvas.width;
      readback.canvas.height = canvas.height;
    }
    readback.context.clearRect(0, 0, canvas.width, canvas.height);
    readback.context.drawImage(canvas, 0, 0);
    return readback.context;
  }

  function markerColor(canvas) {
    const ctx = readbackContext(canvas);
    const x = Math.floor(canvas.width / 2);
    const y = Math.floor(canvas.height / 2);
    const [r, g, b, a] = ctx.getImageData(x, y, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  // Restyle the window the way a theme switch does: attach a stylesheet through
  // `lumine.styles`, which is what announces the swap to its consumers.
  function restyle(css) {
    const disposable = lumine.styles.addStyleSheet(css);
    styleSheets.push(disposable);
    return disposable;
  }

  function canvasHasInk(canvas) {
    const ctx = readbackContext(canvas);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) {
        return true;
      }
    }
    return false;
  }

  beforeEach(() => {
    workspaceElement = lumine.views.getView(lumine.workspace);
    workspaceElement.style.width = "800px";
    workspaceElement.style.height = "600px";
    globalThis.attachToDOM(workspaceElement);

    specStyle = document.createElement("style");
    specStyle.textContent = `
      .marker.spec-marker { background-color: rgb(255, 0, 0); width: 100%; }
      .marker.spec-plain { background-color: rgb(0, 255, 0); }
      .marker.marker-speclayer { background-color: rgb(0, 128, 255); }
    `;
    document.head.appendChild(specStyle);
    styleSheets = [];
  });

  afterEach(() => {
    specStyle.remove();
    for (const disposable of styleSheets) {
      disposable.dispose();
    }
  });

  describe("activation", () => {
    it("activates as a renderer of the marker hub's layers", async () => {
      await activate();
      assert.equal(lumine.packages.isPackageActive("scrollmap"), true);
      const editor = await lumine.workspace.open();
      await waitFor(() => editor.getElement().querySelector(".scrollmap"));
      assert.equal(markerMain.registry.sets.get(editor).refs, 1);
    });

    it("defers editor UI until after synchronous service wiring", async (t) => {
      const mainModule = await activate();
      mainModule.consumer.dispose();

      const disposable = () => ({ dispose() {} });
      const registry = {
        onDidChangeItems: t.mock.fn(disposable),
        onDidChangeLayers: t.mock.fn(disposable),
      };
      const observeTextEditorsResult = disposable();
      const observeTextEditors = t.mock.method(
        lumine.workspace,
        "observeTextEditors",
        () => observeTextEditorsResult,
      );

      const consumer = mainModule.consumeMarkerRegistry(registry);

      assert.equal(registry.onDidChangeItems.mock.callCount(), 0);
      assert.equal(observeTextEditors.mock.callCount(), 0);

      await null;
      assert.ok(registry.onDidChangeItems.mock.callCount() > 0);
      assert.ok(observeTextEditors.mock.callCount() > 0);

      consumer.dispose();
      assert.equal(mainModule.registry, null);
    });

    it("leaves shared scrollbar geometry to the core", async () => {
      await activate();
      assert.equal(document.querySelector('style[data-scrollmap="scrollbar-geometry"]'), null);
    });
  });

  describe("scrollmap:toggle", () => {
    let mainModule, editor, strip;

    beforeEach(async () => {
      mainModule = await activate();
      editor = await lumine.workspace.open();
      editor.setText(Array(40).fill("scrollmap toggle").join("\n"));
      strip = await waitFor(() => mainModule.scrollmapForEditor(editor));
      // Parsing and the attachment frame may refresh rows independently of a toggle.
      await editor.whenGrammarSettled();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      lumine.views.performDocumentUpdate();
    });

    const toggle = () => lumine.commands.dispatch(workspaceElement, "scrollmap:toggle");

    it("hides and shows the strip while retaining its shared layer and handle", async (t) => {
      const mockResult = [{ row: 0, end: 39 }];
      const getItems = t.mock.fn(() => mockResult);
      markerMain.consumeMarkerLayer({ name: "speclayer", getItems });
      lumine.views.performDocumentUpdate();
      const layer = strip.handle.layerFor("speclayer");
      layer.cache.set("retained", true);
      const refs = markerMain.registry.sets.get(editor).refs;
      const computes = getItems.mock.callCount();

      toggle();
      assert.equal(strip.element.hidden, true);
      assert.equal(getComputedStyle(strip.element).display, "none");
      assert.equal(strip.destroyed, false);
      assert.equal(strip.handle.layerFor("speclayer"), layer);
      assert.equal(markerMain.registry.sets.get(editor).refs, refs);
      assert.equal(markerMain.registry.isEnabled("speclayer"), true);

      toggle();
      await waitFor(() => canvasHasInk(strip.canvas.canvas));
      assert.equal(strip.element.hidden, false);
      assert.equal(strip.handle.layerFor("speclayer"), layer);
      assert.equal(layer.cache.get("retained"), true);
      assert.equal(getItems.mock.callCount(), computes);
    });

    it("cancels pending repaint and draws fresh items and styles when shown", async (t) => {
      let rows = [{ row: 0, end: 39 }];
      const getItems = t.mock.fn(() => rows);
      markerMain.consumeMarkerLayer({ name: "speclayer", getItems });
      lumine.views.performDocumentUpdate();
      await waitFor(() => canvasHasInk(strip.canvas.canvas));
      const draw = t.mock.method(strip.canvas, "draw");
      strip.updateView();
      assert.notEqual(strip.pendingUpdate, null);
      toggle();
      assert.equal(strip.pendingUpdate, null);
      rows = [{ row: 0, end: 38 }];
      strip.handle.layerFor("speclayer").updateSync();
      restyle(".scrollmap .marker.marker-speclayer { background-color: rgb(0, 255, 0); }");
      strip.updateTheme();
      strip.drawMarkers();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      assert.equal(draw.mock.callCount(), 0);
      const computes = getItems.mock.callCount();

      toggle();
      await waitFor(() => draw.mock.callCount() > 0);
      assert.deepEqual(strip.handle.layerFor("speclayer").items, rows);
      assert.equal(markerColor(strip.canvas.canvas), "rgba(0, 255, 0, 255)");
      assert.equal(getItems.mock.callCount(), computes);
    });

    it("applies hidden state to newly opened editors without hiding custom widgets", async () => {
      const widget = new (mainModule.provideScrollmapWidget())();
      workspaceElement.appendChild(widget.element);
      toggle();
      const otherEditor = await lumine.workspace.open();
      const otherStrip = await waitFor(() => mainModule.scrollmapForEditor(otherEditor));
      assert.equal(otherStrip.element.hidden, true);
      assert.equal(widget.element.hidden, false);
      toggle();
      assert.equal(strip.element.hidden, false);
      assert.equal(otherStrip.element.hidden, false);
      assert.equal(widget.element.hidden, false);
      widget.destroy();
    });
  });

  describe("scrollmap.widget service", () => {
    let Simplemap, mainModule;

    beforeEach(async () => {
      mainModule = await activate();
      Simplemap = mainModule.provideScrollmapWidget();
    });

    it("skips identical widget frames and follows mutable items and resized geometry", (t) => {
      const widget = new Simplemap();
      widget.element.style.cssText = "width: 20px; height: 200px;";
      workspaceElement.appendChild(widget.element);
      const item = { prc: 10, cls: "spec-plain" };
      const draw = t.mock.method(widget.canvas, "draw");
      try {
        widget.setItems([item]);
        widget.setItems([{ ...item }]);
        assert.equal(draw.mock.callCount(), 1);
        item.prc = 30;
        widget.setItems([item]);
        assert.equal(draw.mock.callCount(), 2);
        widget.element.style.height = "300px";
        widget.setItems([item]);
        assert.equal(draw.mock.callCount(), 3);
        assert.equal(draw.mock.calls.at(-1).arguments[2], 300);
      } finally {
        widget.destroy();
      }
    });

    it("makes retired widgets inert", (t) => {
      const widget = new Simplemap();
      widget.element.style.cssText = "width: 20px; height: 200px;";
      workspaceElement.appendChild(widget.element);
      const draw = t.mock.method(widget.canvas, "draw");
      widget.destroy();
      widget.setItems([{ prc: 10, cls: "spec-plain" }]);
      widget.update();
      widget.updateTheme();
      widget.drawMarkers();
      assert.equal(draw.mock.callCount(), 0);
    });

    it("provides an instantiable class exposing element, setItems and destroy", () => {
      const simplemap = new Simplemap();
      assert.equal(simplemap.element instanceof HTMLElement, true);
      assert.equal(simplemap.element.classList.contains("simplemap"), true);
      assert.notEqual(simplemap.element.querySelector("canvas.scrollmap-canvas"), null);
      assert.equal(typeof simplemap.setItems, "function");
      assert.equal(typeof simplemap.destroy, "function");
    });

    it("renders markers on the canvas from percent-based items", () => {
      const container = document.createElement("div");
      container.style.cssText = "position: relative; width: 20px; height: 200px;";
      workspaceElement.appendChild(container);

      const simplemap = new Simplemap();
      simplemap.element.style.width = "20px";
      simplemap.element.style.height = "200px";
      container.appendChild(simplemap.element);

      const canvas = simplemap.element.querySelector("canvas.scrollmap-canvas");
      assert.equal(canvasHasInk(canvas), false);

      simplemap.setItems([
        { prc: 10, cls: "spec-marker" },
        { prc: 50, end: 60, cls: "spec-marker" },
      ]);

      // Style probes are created for every rendered marker class.
      const probes = simplemap.element.querySelectorAll(".scrollmap-style-resolver .marker");
      assert.equal(probes.length, 1);
      assert.equal(canvasHasInk(canvas), true);

      simplemap.setItems([]);
      assert.equal(canvasHasInk(canvas), false);

      simplemap.destroy();
      assert.equal(simplemap.element.parentNode, null);
    });

    it("stretches markers over the whole width for the full position", () => {
      const container = document.createElement("div");
      container.style.cssText = "position: relative; width: 20px; height: 200px;";
      workspaceElement.appendChild(container);

      const simplemap = new Simplemap();
      simplemap.element.style.width = "20px";
      simplemap.element.style.height = "200px";
      container.appendChild(simplemap.element);

      simplemap.setItems([
        { prc: 10, cls: "spec-plain" },
        { prc: 50, end: 60, position: "full", cls: "spec-plain" },
      ]);

      const resolver = simplemap.element.querySelector(".scrollmap-style-resolver");
      const centered = resolver.querySelector(".marker:not(.full)");
      const full = resolver.querySelector(".marker.full");
      assert.equal(full.offsetWidth, 20);
      assert.ok(centered.offsetWidth < full.offsetWidth);
      assert.equal(full.offsetLeft, 0);

      simplemap.destroy();
      container.remove();
    });

    it("repaints its canvas when the window is restyled", async () => {
      const container = document.createElement("div");
      container.style.cssText = "position: relative; width: 20px; height: 200px;";
      workspaceElement.appendChild(container);

      const simplemap = new Simplemap();
      simplemap.element.style.width = "20px";
      simplemap.element.style.height = "200px";
      container.appendChild(simplemap.element);
      simplemap.setItems([{ prc: 0, end: 100, cls: "spec-plain" }]);

      const canvas = simplemap.element.querySelector("canvas.scrollmap-canvas");
      assert.equal(markerColor(canvas), "rgba(0, 255, 0, 255)");

      restyle(".simplemap .marker.spec-plain { background-color: rgb(255, 255, 0); }");
      await null;
      assert.equal(markerColor(canvas), "rgba(255, 255, 0, 255)");

      simplemap.destroy();
      container.remove();
    });

    it("stops following restyles once destroyed", async (t) => {
      const simplemap = new Simplemap();
      simplemap.destroy();

      t.mock.method(simplemap, "drawMarkers", () => {});
      restyle(".simplemap .marker.spec-plain { background-color: rgb(255, 255, 0); }");
      await null;
      assert.equal(simplemap.drawMarkers.mock.callCount(), 0);
    });
  });

  describe("editor scrollmaps", () => {
    let editor, editorElement, mainModule, scrollmap;

    beforeEach(async () => {
      editor = await lumine.workspace.open();
      editor.setText(Array(100).fill("hello world").join("\n"));
      editorElement = lumine.views.getView(editor);
      await waitFor(() => editorElement.querySelector(".vertical-scrollbar"));
      mainModule = await activate();
      await waitFor(() => mainModule.scrollmapForEditor(editor));
      scrollmap = mainModule.scrollmapForEditor(editor);
    });

    // The strip used to take its width from a CSS variable measured off a live
    // scrollbar element, which reports 0 for an editor whose content fits: the
    // markers of a short file stayed invisible until a file long enough to
    // scroll was opened.
    it("draws for an editor too short to have a scrollbar", async () => {
      const shortEditor = await lumine.workspace.open();
      shortEditor.setText("one line");
      const shortElement = lumine.views.getView(shortEditor);
      await waitFor(() => mainModule.scrollmapForEditor(shortEditor));
      const shortMap = mainModule.scrollmapForEditor(shortEditor);

      // No scrollbar is rendered, which is the whole point of the case.
      const scrollbar = shortElement.querySelector(".vertical-scrollbar");
      assert.equal(scrollbar.offsetWidth - scrollbar.clientWidth, 0);

      markerMain.consumeMarkerLayer({
        name: "speclayer",
        getItems: () => [{ row: 0 }],
      });
      lumine.views.performDocumentUpdate();

      const canvas = shortMap.element.querySelector("canvas.scrollmap-canvas");
      await waitFor(() => canvasHasInk(canvas));
      assert.ok(shortMap.element.offsetWidth > 0);
    });

    it("uses the core's local track geometry", async (t) => {
      const geometry = lumine.scrollbars.getGeometry(editorElement);
      const getGeometry = lumine.scrollbars.getGeometry.bind(lumine.scrollbars);
      t.mock.method(lumine.scrollbars, "getGeometry", (element) => {
        return element === editorElement ? { ...geometry, verticalSize: 9 } : getGeometry(element);
      });

      markerMain.consumeMarkerLayer({
        name: "speclayer",
        getItems: () => [{ row: 0, end: 99 }],
      });
      lumine.views.performDocumentUpdate();

      const canvas = scrollmap.element.querySelector("canvas.scrollmap-canvas");
      await waitFor(() => canvasHasInk(canvas));
      assert.equal(scrollmap.element.style.width, "9px");
    });

    it("attaches a noninteractive canvas inside the shared track", () => {
      assert.equal(scrollmap.element.classList.contains("scrollmap"), true);
      assert.equal(editorElement.contains(scrollmap.element), true);
      assert.equal(scrollmap.element.parentNode, lumine.scrollbars.getVerticalTrack(editorElement));
      assert.equal(getComputedStyle(scrollmap.element).pointerEvents, "none");
      assert.notEqual(scrollmap.element.querySelector("canvas.scrollmap-canvas"), null);
    });

    it("draws the layers the marker hub computes", async () => {
      const disposable = markerMain.consumeMarkerLayer({
        name: "speclayer",
        description: "Spec layer",
        getItems: () => [{ row: 0 }, { row: 5, end: 8, cls: "extra" }],
      });

      const layer = scrollmap.handle.layerFor("speclayer");
      assert.notEqual(layer, undefined);

      lumine.views.performDocumentUpdate();
      assert.equal(layer.items.length, 2);

      const regions = [];
      scrollmap.regionsFor(layer, 1, 1, regions);
      assert.ok(regions[0].className.includes("marker-speclayer"));
      assert.ok(regions[1].className.includes("extra"));
      assert.equal(typeof regions[0].y, "number");
      assert.ok(regions[1].height > regions[0].height);

      const canvas = scrollmap.element.querySelector("canvas.scrollmap-canvas");
      await waitFor(() => canvasHasInk(canvas));

      disposable.dispose();
      assert.equal(scrollmap.handle.layerFor("speclayer"), undefined);
      assert.equal(markerMain.registry.providers.has("speclayer"), false);
    });

    it("sorts and merges adjacent items for layers with the merge flag", () => {
      markerMain.consumeMarkerLayer({
        name: "speclayer",
        merge: true,
        getItems: () => [
          { row: 20, end: 21, cls: "extra" },
          { row: 6, end: 8 },
          { row: 0 },
          { row: 9 },
          { row: 22, cls: "extra" },
          { row: 1, end: 2 },
        ],
      });

      lumine.views.performDocumentUpdate();

      const layer = scrollmap.handle.layerFor("speclayer");
      const items = layer.items.map(({ row, end, cls }) => ({ row, end, cls }));
      assert.deepEqual(items, [
        { row: 0, end: 2, cls: undefined },
        { row: 6, end: 9, cls: undefined },
        { row: 20, end: 22, cls: "extra" },
      ]);
    });

    // `did-update-decorations` arrives on every keystroke of a decorated
    // cursor layer, so a draw that changes nothing has to cost a comparison,
    // not a canvas rebuild.
    it("skips the repaint when nothing it draws changed", (t) => {
      let rows = [{ row: 1 }, { row: 5 }];
      markerMain.consumeMarkerLayer({ name: "speclayer", getItems: () => rows });
      t.mock.method(scrollmap.canvas, "draw");
      lumine.views.performDocumentUpdate();
      scrollmap.drawMarkers();
      assert.equal(scrollmap.canvas.draw.mock.callCount(), 1);

      // Same geometry, same items arrays: the second call is free.
      scrollmap.drawMarkers();
      assert.equal(scrollmap.canvas.draw.mock.callCount(), 1);

      // A recompute that reproduces the same markers keeps the array
      // identity, so it stays free too.
      scrollmap.handle.updateSync();
      scrollmap.drawMarkers();
      assert.equal(scrollmap.canvas.draw.mock.callCount(), 1);

      // Markers that really moved repaint.
      rows = [{ row: 9 }];
      scrollmap.handle.updateSync();
      scrollmap.drawMarkers();
      assert.equal(scrollmap.canvas.draw.mock.callCount(), 2);
    });

    it("moves an existing marker without measuring the strip again during paint", (t) => {
      let row = 1;
      markerMain.consumeMarkerLayer({ name: "speclayer", getItems: () => [{ row }] });
      lumine.views.performDocumentUpdate();
      scrollmap.drawMarkers();
      const readWidth = t.mock.getter(scrollmap.element, "clientWidth");
      const readHeight = t.mock.getter(scrollmap.element, "clientHeight");
      const paint = t.mock.method(scrollmap.canvas, "draw");
      for (row = 2; row <= 12; row++) {
        scrollmap.handle.updateSync();
        scrollmap.drawMarkers();
      }
      assert.equal(paint.mock.callCount(), 11);
      assert.equal(readWidth.mock.callCount(), 0);
      assert.equal(readHeight.mock.callCount(), 0);
    });

    // The hub keeps items full-length whatever the threshold says; hiding a
    // noisy layer is this strip's own draw-time call, scaled by its setting.
    it("keeps a layer's items past its threshold but paints nothing", (t) => {
      lumine.config.set("scrollmap.specThreshold", 2);
      const mockResult2 = [{ row: 0 }, { row: 5 }, { row: 10 }];
      const getItems = t.mock.fn(() => mockResult2);
      markerMain.consumeMarkerLayer({
        name: "speclayer",
        threshold: "scrollmap.specThreshold",
        getItems,
      });

      lumine.views.performDocumentUpdate();

      const layer = scrollmap.handle.layerFor("speclayer");
      assert.equal(layer.items.length, 3);
      assert.equal(layer.limit, 2);

      const canvas = scrollmap.element.querySelector("canvas.scrollmap-canvas");
      scrollmap.drawMarkers();
      assert.equal(canvasHasInk(canvas), false);

      // Raising the renderer's own scale shows the layer again -- without the
      // hub ever re-running getItems.
      const computes = getItems.mock.callCount();
      lumine.config.set("scrollmap.thresholdScale", 2);
      scrollmap.drawMarkers();
      assert.equal(canvasHasInk(canvas), true);
      assert.equal(getItems.mock.callCount(), computes);

      // And so does raising the layer's own limit.
      lumine.config.set("scrollmap.thresholdScale", 1);
      scrollmap.drawMarkers();
      assert.equal(canvasHasInk(canvas), false);
      lumine.config.set("scrollmap.specThreshold", 5);
      scrollmap.drawMarkers();
      assert.equal(canvasHasInk(canvas), true);
      assert.equal(getItems.mock.callCount(), computes);
    });

    it("leaves the provider's item objects untouched", () => {
      const items = [{ row: 0 }, { row: 5, end: 8 }];
      markerMain.consumeMarkerLayer({
        name: "speclayer",
        getItems: () => items,
      });

      lumine.views.performDocumentUpdate();

      assert.equal(scrollmap.handle.layerFor("speclayer").items.length, 2);
      assert.deepEqual(items, [{ row: 0 }, { row: 5, end: 8 }]);
    });

    it("refuses a second provider with an already registered name", (t) => {
      t.mock.method(console, "warn", () => {});
      const first = markerMain.consumeMarkerLayer({
        name: "speclayer",
        getItems: () => [{ row: 0 }],
      });
      const second = markerMain.consumeMarkerLayer({
        name: "speclayer",
        getItems: () => [{ row: 5 }],
      });

      assert.notEqual(scrollmap.handle.layerFor("speclayer"), undefined);

      // Disposing the rejected consumer must not unregister the winner.
      second.dispose();
      assert.equal(markerMain.registry.providers.has("speclayer"), true);
      assert.notEqual(scrollmap.handle.layerFor("speclayer"), undefined);

      first.dispose();
      assert.equal(markerMain.registry.providers.has("speclayer"), false);
    });

    it("applies the layer position class and lets an item override it", () => {
      markerMain.consumeMarkerLayer({
        name: "speclayer",
        position: "left",
        getItems: () => [{ row: 0 }, { row: 5, end: 8, position: "full", cls: "extra" }],
      });

      lumine.views.performDocumentUpdate();

      const regions = [];
      scrollmap.regionsFor(scrollmap.handle.layerFor("speclayer"), 1, 1, regions);
      assert.equal(regions[0].className, "marker marker-speclayer left");
      assert.equal(regions[1].className, "marker marker-speclayer full extra");
    });

    it("clears globally disabled layers and refreshes them when enabled", async (t) => {
      let row = 0;
      const getItems = t.mock.fn(() => [{ row }]);
      markerMain.consumeMarkerLayer({
        name: "speclayer",
        getItems,
      });
      lumine.views.performDocumentUpdate();
      await waitFor(() => scrollmap.handle.layerFor("speclayer").items.length === 1);
      const canvas = scrollmap.element.querySelector("canvas.scrollmap-canvas");
      scrollmap.drawMarkers();
      assert.equal(canvasHasInk(canvas), true);

      lumine.config.set("marker.disabledLayers", ["speclayer"]);
      scrollmap.drawMarkers();
      assert.equal(scrollmap.handle.layerFor("speclayer"), undefined);
      assert.equal(canvasHasInk(canvas), false);
      const computes = getItems.mock.callCount();
      row = 5;
      editor.setCursorBufferPosition([1, 0]);
      lumine.views.performDocumentUpdate();
      assert.equal(getItems.mock.callCount(), computes);

      lumine.config.set("marker.disabledLayers", []);
      lumine.views.performDocumentUpdate();
      await waitFor(() => scrollmap.handle.layerFor("speclayer")?.items[0]?.row === 5);
      scrollmap.drawMarkers();
      assert.equal(canvasHasInk(canvas), true);
      assert.ok(getItems.mock.callCount() > computes);
    });

    describe("when the window is restyled", () => {
      let canvas;

      beforeEach(async () => {
        markerMain.consumeMarkerLayer({
          name: "speclayer",
          getItems: () => [{ row: 0, end: 99 }],
        });
        lumine.views.performDocumentUpdate();
        canvas = scrollmap.element.querySelector("canvas.scrollmap-canvas");
        await waitFor(() => canvasHasInk(canvas));
      });

      it("repaints the markers in the task that attached the stylesheet", async () => {
        assert.equal(markerColor(canvas), "rgba(0, 128, 255, 255)");

        restyle(".scrollmap .marker.marker-speclayer { background-color: rgb(255, 0, 255); }");
        // Not yet: a theme swap attaches a burst of stylesheets, collapsed here
        // into a single repaint…
        assert.equal(markerColor(canvas), "rgba(0, 128, 255, 255)");

        // …taken on a microtask rather than a timer or an animation frame. The
        // swap runs inside a View Transition that snapshots the window one frame
        // on, so this is the last moment a canvas can join the cross-fade.
        await null;
        assert.equal(markerColor(canvas), "rgba(255, 0, 255, 255)");
      });

      it("repaints when a variant switch restyles without attaching a stylesheet", async () => {
        assert.equal(markerColor(canvas), "rgba(0, 128, 255, 255)");

        // `updateAppearance` mutates the document from inside the cross-fade and
        // announces the resulting variable-cascade change. The variable event
        // covers this path even though no stylesheet lands.
        await lumine.themes.updateAppearance(() => {
          specStyle.textContent = ".marker.marker-speclayer { background-color: rgb(0, 200, 0); }";
        });

        await null;
        assert.equal(markerColor(canvas), "rgba(0, 200, 0, 255)");
      });

      it("leaves the canvas alone when the restyle misses the markers", async (t) => {
        // Every stylesheet attached anywhere in the window arrives here, at any
        // time. Let one through first: it settles the scrollbar measurement and
        // the style digest the guard compares against.
        restyle("/* a stylesheet that changes nothing */");
        await null;

        t.mock.method(scrollmap, "drawMarkers");
        restyle(".unrelated-spec-rule { color: rgb(1, 2, 3); }");
        await null;
        assert.equal(scrollmap.drawMarkers.mock.callCount(), 0);
        assert.equal(markerColor(canvas), "rgba(0, 128, 255, 255)");
      });
    });
  });
});
