const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable } = require("lumine");

describe("scrollmap widget layout visibility", () => {
  let fixture, widget, Simplemap, sheets;

  function items(cls) {
    return ["left", undefined, "right", "full"].map((position, index) => ({
      prc: index * 25,
      height: 4,
      position,
      cls,
    }));
  }

  function coloredColumns(y) {
    const canvas = widget.canvas.canvas;
    const context = canvas.getContext("2d");
    const ratio = canvas.width / 20;
    const columns = [];
    for (let x = 0; x < 20; x++) {
      const pixel = context.getImageData(
        Math.floor((x + 0.5) * ratio),
        Math.floor((y + 0.5) * ratio),
        1,
        1,
      ).data;
      if (pixel[3]) columns.push(x);
    }
    return columns;
  }

  function expectPositions() {
    assert.deepEqual(coloredColumns(0), [0, 1, 2, 3]);
    assert.deepEqual(coloredColumns(50), [6, 7, 8, 9, 10, 11, 12, 13]);
    assert.deepEqual(coloredColumns(100), [16, 17, 18, 19]);
    assert.deepEqual(
      coloredColumns(150),
      Array.from({ length: 20 }, (_, index) => index),
    );
  }

  beforeEach(async () => {
    await lumine.packages.activatePackage("marker");
    const main = (await lumine.packages.activatePackage("scrollmap")).mainModule;
    Simplemap = main.provideScrollmapWidget();
    fixture = document.createElement("div");
    fixture.style.cssText = "position:relative;width:20px;height:200px;display:none";
    globalThis.attachToDOM(fixture);
    sheets = [
      lumine.styles.addStyleSheet(
        ".marker.layout-a { background-color: rgb(255, 0, 0); } " +
          ".marker.layout-b { background-color: rgb(0, 255, 0); }",
      ),
    ];
  });

  afterEach(() => {
    widget?.destroy();
    fixture.remove();
    for (const sheet of sheets) sheet.dispose();
  });

  it("defers hidden bound markers and paints all positions after reveal at the same geometry", async (t) => {
    const geometry = { verticalSize: 20, viewportHeight: 200 };
    const getVerticalTrackResult = fixture;
    t.mock.method(lumine.scrollbars, "getVerticalTrack", () => getVerticalTrackResult);
    const getGeometryResult = geometry;
    t.mock.method(lumine.scrollbars, "getGeometry", () => getGeometryResult);
    t.mock.method(lumine.scrollbars, "observe", (_element, callback) => {
      callback(geometry);
      return new Disposable();
    });
    widget = new Simplemap({ scrollElement: fixture });
    const draw = t.mock.method(widget.canvas, "draw");
    widget.setItems(items("layout-a"));
    lumine.views.performDocumentUpdate();

    assert.equal(widget.element.style.width, "20px");
    assert.equal(widget.element.style.height, "200px");
    assert.equal(draw.mock.callCount(), 0);
    assert.equal(widget.drawSignature, null);
    assert.equal(widget.canvas.styles.cache.size, 0);

    fixture.style.display = "";
    await waitForFrames(() => widget.drawSignature !== null);

    assert.ok(draw.mock.callCount() > 0);
    expectPositions();

    draw.mock.resetCalls();
    const width = t.mock.getter(widget.element, "clientWidth");
    const height = t.mock.getter(widget.element, "clientHeight");
    widget.setItems(items("layout-a"));
    lumine.views.performDocumentUpdate();
    assert.equal(draw.mock.callCount(), 0);
    assert.equal(width.mock.callCount(), 0);
    assert.equal(height.mock.callCount(), 0);

    fixture.style.display = "none";
    widget.setItems(items("layout-b"));
    lumine.views.performDocumentUpdate();
    assert.equal(draw.mock.callCount(), 0);
    assert.equal(widget.drawnItems[0].cls, "layout-a");
    fixture.style.display = "";
    widget.setItems(items("layout-b"));
    lumine.views.performDocumentUpdate();
    assert.equal(draw.mock.callCount(), 1);
    assert.equal(widget.drawnItems[0].cls, "layout-b");
    expectPositions();
  });

  it("measures a standalone widget once per update and never after retirement", (t) => {
    widget = new Simplemap();
    widget.element.style.cssText = "width:20px;height:200px";
    fixture.appendChild(widget.element);
    fixture.style.display = "";
    const width = t.mock.getter(widget.element, "clientWidth");
    const height = t.mock.getter(widget.element, "clientHeight");
    widget.setItems(items("layout-a"));
    assert.equal(width.mock.callCount(), 1);
    assert.equal(height.mock.callCount(), 1);
    expectPositions();
    widget.destroy();
    width.mock.resetCalls();
    height.mock.resetCalls();
    widget.drawMarkers();
    assert.equal(width.mock.callCount(), 0);
    assert.equal(height.mock.callCount(), 0);
  });

  it("resolves new marker classes and theme colors after an unchanged-size standalone widget returns", async (t) => {
    widget = new Simplemap();
    widget.element.style.width = "20px";
    widget.element.style.height = "200px";
    fixture.appendChild(widget.element);
    fixture.style.display = "";
    widget.setItems(items("layout-a"));
    // setItems paints synchronously. Wait for the observer's first nonzero
    // delivery too, before testing a later hide/reveal at that same size.
    const layoutRefresh = t.mock.method(widget.canvas, "invalidate");
    await waitForFrames(() => layoutRefresh.mock.callCount() > 0 && widget.drawSignature !== null);
    expectPositions();

    fixture.style.display = "none";
    await waitForFrames(() => widget.drawSignature === null);
    const draw = t.mock.method(widget.canvas, "draw");
    widget.setItems(items("layout-b"));
    sheets.push(
      lumine.styles.addStyleSheet(".marker.layout-b { background-color: rgb(0, 0, 255); }"),
    );
    await flushMicrotasks();
    widget.updateTheme();
    widget.drawMarkers(20, 200);
    assert.equal(draw.mock.callCount(), 0);
    assert.equal(widget.canvas.styles.cache.size, 0);

    fixture.style.display = "";
    await waitForFrames(() => widget.drawSignature !== null);

    expectPositions();
    const ratio = widget.canvas.canvas.width / 20;
    const pixel = widget.canvas.canvas
      .getContext("2d")
      .getImageData(Math.floor(18.5 * ratio), Math.floor(100.5 * ratio), 1, 1).data;
    assert.deepEqual(Array.from(pixel), [0, 0, 255, 255]);
  });

  it("paints standalone item changes and restyles when a hide and reveal share one task", async (t) => {
    widget = new Simplemap();
    widget.element.style.width = "20px";
    widget.element.style.height = "200px";
    fixture.appendChild(widget.element);
    fixture.style.display = "";
    widget.setItems(items("layout-a"));
    const layoutRefresh = t.mock.method(widget.canvas, "invalidate");
    await waitForFrames(() => layoutRefresh.mock.callCount() > 0 && widget.drawSignature !== null);
    expectPositions();
    layoutRefresh.mock.resetCalls();

    fixture.style.display = "none";
    widget.setItems(items("layout-b"));
    assert.equal(widget.drawnItems[0].cls, "layout-a");
    fixture.style.display = "";
    await waitForFrames(() => widget.drawnItems[0]?.cls === "layout-b");

    expectPositions();
    const ratio = widget.canvas.canvas.width / 20;
    const pixel = widget.canvas.canvas
      .getContext("2d")
      .getImageData(Math.floor(18.5 * ratio), Math.floor(100.5 * ratio), 1, 1).data;
    assert.deepEqual(Array.from(pixel), [0, 255, 0, 255]);
    assert.equal(layoutRefresh.mock.callCount(), 0);
    assert.equal(widget.pendingUpdate, null);

    fixture.style.display = "none";
    sheets.push(
      lumine.styles.addStyleSheet(".marker.layout-b { background-color: rgb(0, 0, 255); }"),
    );
    widget.updateTheme();
    fixture.style.display = "";
    await waitForFrames(() => widget.drawSignature !== null && widget.pendingUpdate === null);

    expectPositions();
    const recolored = widget.canvas.canvas
      .getContext("2d")
      .getImageData(Math.floor(18.5 * ratio), Math.floor(100.5 * ratio), 1, 1).data;
    assert.deepEqual(Array.from(recolored), [0, 0, 255, 255]);
  });
});
