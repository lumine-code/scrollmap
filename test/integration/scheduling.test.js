const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");

function isCloseTo(actual, expected, precision = 2) {
  if (actual === null || expected === null) throw new TypeError("Expected numbers");
  if (Math.abs(expected) === Infinity) return actual === expected;
  const scale = 10 ** (precision + 1);
  return Math.round(Math.abs(expected - actual) * scale) <= (10 ** -precision / 2) * scale;
}
describe("scrollmap frame scheduling", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  let main, marker, editor, strip, layer, row, reads, writes;

  function drain(queue, { includeCancelled = false } = {}) {
    while (queue.length) {
      const job = queue.shift();
      if (!job.cancelled || includeCancelled) job.callback();
    }
  }

  function frame() {
    drain(writes);
    drain(reads);
    drain(writes);
  }

  beforeEach(async (t) => {
    const workspace = lumine.workspace.getElement();
    workspace.style.width = "800px";
    workspace.style.height = "600px";
    globalThis.attachToDOM(workspace);
    lumine.config.set("marker.cursors.enabled", false);
    marker = (await lumine.packages.activatePackage("marker")).mainModule;
    main = (await lumine.packages.activatePackage("scrollmap")).mainModule;
    editor = await lumine.workspace.open();
    editor.setText("marker row\n".repeat(100));
    await conditionPromise(() => !!main.scrollmapForEditor(editor));
    strip = main.scrollmapForEditor(editor);
    row = 1;
    marker.consumeMarkerLayer({ name: "frame-test", getItems: () => [{ row }] });
    strip.handle.updateSync();
    lumine.views.performDocumentUpdate();

    reads = [];
    writes = [];
    const { Disposable } = require("lumine");
    for (const [method, queue] of [
      ["readDocument", reads],
      ["updateDocument", writes],
    ]) {
      t.mock.method(lumine.views, method, (callback) => {
        const job = { callback, cancelled: false };
        queue.push(job);
        return new Disposable(() => (job.cancelled = true));
      });
    }
    layer = strip.handle.layerFor("frame-test");
  });

  it("observes one complete decoration update per publication", (t) => {
    const markers = editor.addMarkerLayer({ maintainHistory: false });
    const update = t.mock.method(strip, "updateView");
    editor.batchDecorations(() => {
      for (let i = 0; i < 100; i++) {
        const mark = markers.markBufferRange([
          [i, 0],
          [i, 1],
        ]);
        editor.decorateMarker(mark, { type: "text", class: "example" });
      }
    });
    assert.equal(update.mock.callCount(), 1);
    frame();
    update.mock.resetCalls();
    editor.batchDecorations(() => markers.destroy());
    assert.equal(update.mock.callCount(), 1);
    frame();
    assert.equal(strip.pendingUpdate, null);
  });

  it("measures the box for fresh marker styles rather than position changes", (t) => {
    strip.drawMarkers();
    assert.ok(strip.drawSignature);
    const width = t.mock.getter(strip.element, "clientWidth");
    const height = t.mock.getter(strip.element, "clientHeight");
    const draw = t.mock.method(strip.canvas, "draw");
    strip.updateView();
    frame();
    assert.equal(draw.mock.callCount(), 0);
    assert.equal(width.mock.callCount(), 0);
    assert.equal(height.mock.callCount(), 0);

    row = 10;
    layer.update();
    frame();
    assert.equal(draw.mock.callCount(), 1);
    assert.equal(width.mock.callCount(), 0);
    assert.equal(height.mock.callCount(), 0);

    marker.consumeMarkerLayer({ name: "extra-probe", getItems: () => [{ row: 3 }] });
    frame();
    assert.equal(draw.mock.callCount(), 2);
    assert.ok(width.mock.callCount() > 0);
    assert.ok(height.mock.callCount() > 0);
  });

  it("paints the newest provider data once in the frame that computes it", (t) => {
    const draw = t.mock.method(strip.canvas, "draw");
    // Decoration invalidation can precede the provider's new data.
    strip.updateView();
    row = 20;
    layer.update();
    row = 40;
    layer.update();

    frame();

    assert.deepEqual(layer.items, [{ row: 40 }]);
    assert.equal(draw.mock.callCount(), 1);
    const expectedY =
      (editor.component.pixelPositionAfterBlocksForRow(40) *
        editor.component.getScrollContainerClientHeight()) /
      editor.component.getScrollHeight();
    assert.ok(isCloseTo(draw.mock.calls.at(-1).arguments[0][0].y, expectedY));
    assert.equal(strip.pendingUpdate, null);
  });

  it("leaves unselected rows clear on the canvas before mouseup", (t) => {
    editor.setText(
      ["abcde", ...Array(50).fill(""), "abcde", ...Array(48).fill("a"), "abcde"].join("\n"),
    );
    lumine.config.set("marker.cursors.enabled", true);
    frame();
    const draw = t.mock.method(strip.canvas, "draw");
    const session = editor.beginColumnSelection([0, 2]);
    session.update([100, 4]);
    frame();
    const cursorRegions = () =>
      draw.mock.calls
        .at(-1)
        .arguments[0].filter((region) => region.className === "marker marker-cursors");
    const preview = cursorRegions();
    assert.equal(preview.length, 3);
    assert.ok(preview[0].y + preview[0].height < preview[1].y);
    assert.ok(preview[1].y + preview[1].height < preview[2].y);
    session.commit();
    frame();
    assert.deepEqual(cursorRegions(), preview);
  });

  it("paints a moving column in the current frame and removes it on cancel", (t) => {
    lumine.config.set("marker.cursors.enabled", true);
    editor.setCursorBufferPosition([0, 0]);
    frame();
    const draw = t.mock.method(strip.canvas, "draw");
    const session = editor.beginColumnSelection([1, 1]);
    session.update([40, 3]);
    session.update([80, 4]);
    frame();
    assert.equal(draw.mock.callCount(), 1);
    const selection = () =>
      draw.mock.calls
        .at(-1)
        .arguments[0].find((region) => region.className.includes("marker-cursors full selection"));
    const height = selection().height;
    assert.ok(height > 0);
    assert.equal(editor.getCursorCount(), 1);
    session.update([20, 4]);
    frame();
    assert.ok(selection().height < height);
    session.cancel();
    frame();
    assert.equal(selection(), undefined);
  });

  it("tracks continuous Enter edits without provider or decoration updates", (t) => {
    const { Disposable } = require("lumine");
    t.mock.method(editor, "onDidUpdateDecorations", () => new Disposable());
    const isolated = new strip.constructor(editor, marker.provideMarkerRegistry(), { scale: 1 });
    strip.element.parentNode.appendChild(isolated.element);
    try {
      isolated.handle.updateSync();
      isolated.drawMarkers();
      const items = layer.items;
      const stopped = t.mock.fn();
      const stopSubscription = editor.onDidStopChanging(stopped);
      const draw = t.mock.method(isolated.canvas, "draw");
      editor.setCursorBufferPosition([50, 0]);
      for (let index = 0; index < 5; index++) {
        editor.insertNewline();
        frame();
        assert.equal(draw.mock.callCount(), index + 1);
        assert.equal(layer.items, items);
      }
      assert.equal(stopped.mock.callCount(), 0);
      stopSubscription.dispose();
    } finally {
      isolated.destroy();
    }
  });

  it("waits for late editor measurements before projecting scrollbar geometry", (t) => {
    const draw = t.mock.method(strip.canvas, "draw");
    let trackHeight = 300;
    const getGeometry = lumine.scrollbars.getGeometry.bind(lumine.scrollbars);
    t.mock.method(lumine.scrollbars, "getGeometry", (element) => {
      const geometry = getGeometry(element);
      return element === editor.getElement()
        ? { ...geometry, verticalTrackSize: trackHeight }
        : geometry;
    });
    strip.updateView();
    // A later reader can publish a newly measured track height. Paint must
    // project into that value rather than the earlier geometry snapshot.
    lumine.views.readDocument(() => (trackHeight = 280));

    frame();

    assert.equal(draw.mock.callCount(), 1);
    assert.equal(draw.mock.calls.at(-1).arguments[2], 280);
  });

  it("reuses unchanged layer projections and invalidates them when row geometry moves", (t) => {
    const fixedProvider = marker.consumeMarkerLayer({
      name: "fixed-projection",
      getItems: () => [{ row: 60 }],
    });
    strip.handle.updateSync();
    frame();
    const fixed = strip.handle.layerFor("fixed-projection");
    const project = t.mock.method(strip, "regionsFor");
    row = 25;
    layer.update();
    frame();
    assert.deepEqual(
      globalThis.callArgs(project).map(([current]) => current),
      [layer],
    );
    project.mock.resetCalls();
    const version = editor.component.getRowGeometryVersion();
    const getRowGeometryVersionResult = version + 1;
    t.mock.method(editor.component, "getRowGeometryVersion", () => getRowGeometryVersionResult);
    strip.updateView();
    frame();
    assert.ok(
      globalThis
        .callArgs(project)
        .map(([current]) => current)
        .includes(fixed),
    );
    assert.ok(
      globalThis
        .callArgs(project)
        .map(([current]) => current)
        .includes(layer),
    );
    fixedProvider.dispose();
  });

  it("cancels the paint when hidden between document reads and writes", (t) => {
    const draw = t.mock.method(strip.canvas, "draw");
    strip.updateView();
    drain(reads);
    strip.setVisible(false);
    drain(writes, { includeCancelled: true });
    assert.equal(draw.mock.callCount(), 0);
    assert.equal(strip.pendingUpdate, null);
  });

  it("does not schedule a stale read after destruction", (t) => {
    const draw = t.mock.method(strip.canvas, "draw", () => {});
    strip.updateView();
    strip.destroy();
    drain(reads, { includeCancelled: true });
    assert.deepEqual(writes, []);
    assert.equal(draw.mock.callCount(), 0);
  });
});

describe("scrollmap initial frame scheduling", () => {
  // Processing fixtures use a real grammar; None deliberately disables this package.
  beforeEach(async () => {
    await lumine.packages.activatePackage("language-text");
  });

  it("computes attached layers before the first shared document paint", async (t) => {
    const workspace = lumine.workspace.getElement();
    workspace.style.width = "800px";
    workspace.style.height = "600px";
    globalThis.attachToDOM(workspace);
    lumine.config.set("marker.cursors.enabled", false);
    const marker = (await lumine.packages.activatePackage("marker")).mainModule;
    const main = (await lumine.packages.activatePackage("scrollmap")).mainModule;
    main.consumer.dispose();
    const editor = await lumine.workspace.open();
    editor.setText("first shared frame\n".repeat(100));
    lumine.views.performDocumentUpdate();

    const frames = [];
    t.mock.method(window, "requestAnimationFrame", (callback) => {
      frames.push(callback);
      return frames.length;
    });
    const mockResult = [{ row: 12 }];
    const getItems = t.mock.fn(() => mockResult);
    const provider = marker.consumeMarkerLayer({ name: "initial-frame", getItems });
    const service = marker.provideMarkerRegistry();
    const draw = t.mock.method(service.MarkerCanvas.prototype, "draw");
    const consumer = main.consumeMarkerRegistry(service);
    try {
      await flushMicrotasks();
      const strip = main.scrollmapForEditor(editor);
      assert.notEqual(strip, undefined);
      assert.equal(getItems.mock.callCount(), 0);

      lumine.views.performDocumentUpdate();

      assert.ok(frames.length > 0);
      assert.equal(getItems.mock.callCount(), 1);
      assert.deepEqual(strip.handle.layerFor("initial-frame").items, [{ row: 12 }]);
      const paint = draw.mock.calls.findLast((call) => call.this === strip.canvas);
      assert.ok(paint);
      assert.ok(
        paint.arguments[0].some((region) => region.className === "marker marker-initial-frame"),
      );
      assert.equal(strip.pendingUpdate, null);
    } finally {
      consumer.dispose();
      provider.dispose();
    }
  });
});
