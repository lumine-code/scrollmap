const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

function isCloseTo(actual, expected, precision = 2) {
  if (actual === null || expected === null) throw new TypeError("Expected numbers");
  if (Math.abs(expected) === Infinity) return actual === expected;
  const scale = 10 ** (precision + 1);
  return Math.round(Math.abs(expected - actual) * scale) <= (10 ** -precision / 2) * scale;
}
const { Disposable } = require("lumine");

describe("scrollmap widget local geometry", () => {
  let widget, container, track, geometry, changed, subscription, Simplemap;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage("marker");
    const main = (await lumine.packages.activatePackage("scrollmap")).mainModule;
    Simplemap = main.provideScrollmapWidget();
    container = document.createElement("div");
    track = document.createElement("div");
    container.appendChild(track);
    globalThis.attachToDOM(container);
    geometry = { verticalSize: 9, viewportHeight: 200 };
    subscription = new Disposable();
    t.mock.method(subscription, "dispose");
    const getVerticalTrackResult = track;
    t.mock.method(lumine.scrollbars, "getVerticalTrack", () => getVerticalTrackResult);
    t.mock.method(lumine.scrollbars, "getGeometry", () => geometry);
    t.mock.method(lumine.scrollbars, "observe", (element, callback) => {
      assert.equal(element, container);
      changed = callback;
      callback(geometry);
      return subscription;
    });
    widget = new Simplemap({ scrollElement: container });
  });

  afterEach(() => {
    widget?.destroy();
    container.remove();
  });

  it("coalesces item bursts into one paint using the latest local geometry", (t) => {
    const draw = t.mock.method(widget.canvas, "draw", () => {});
    widget.setItems([{ prc: 10 }]);
    widget.setItems([{ prc: 30 }]);
    geometry = { verticalSize: 13, viewportHeight: 300 };
    changed(geometry);
    assert.equal(draw.mock.callCount(), 0);
    lumine.views.performDocumentUpdate();
    assert.equal(widget.element.parentNode, track);
    assert.equal(draw.mock.callCount(), 1);
    assert.equal(draw.mock.calls.at(-1).arguments[1], 13);
    assert.equal(draw.mock.calls.at(-1).arguments[2], 300);
    assert.equal(draw.mock.calls.at(-1).arguments[0][0].y, 90);
  });

  it("keeps identical item and geometry updates free of canvas work", (t) => {
    widget.setItems([{ prc: 10 }]);
    lumine.views.performDocumentUpdate();
    const draw = t.mock.method(widget.canvas, "draw", () => {});
    changed(geometry);
    widget.setItems([{ prc: 10 }]);
    lumine.views.performDocumentUpdate();
    assert.equal(draw.mock.callCount(), 0);
  });

  it("uses a geometry publication that arrives after its read and before paint", (t) => {
    const writes = [];
    t.mock.method(lumine.views, "updateDocument", (callback) => {
      writes.push(callback);
      return new Disposable();
    });
    const draw = t.mock.method(widget.canvas, "draw", () => {});
    widget.setItems([{ prc: 50 }]);
    lumine.views.performDocumentUpdate();
    geometry = { verticalSize: 11, viewportHeight: 320 };
    changed(geometry);
    for (const callback of writes) callback();
    assert.equal(draw.mock.calls.at(-1).arguments[1], 11);
    assert.equal(draw.mock.calls.at(-1).arguments[2], 320);
    assert.equal(draw.mock.calls.at(-1).arguments[0][0].y, 160);
  });

  it("rejoins a replacement track when the core reports changed geometry", () => {
    lumine.views.performDocumentUpdate();
    const next = document.createElement("div");
    container.appendChild(next);
    const mockResult = next;
    lumine.scrollbars.getVerticalTrack.mock.mockImplementation(() => mockResult);
    changed(geometry);
    lumine.views.performDocumentUpdate();
    assert.equal(widget.element.parentNode, next);
  });

  it("projects across the horizontal gutter at the end of a full-height vertical track", (t) => {
    const draw = t.mock.method(widget.canvas, "draw", () => {});
    geometry = {
      layout: "gutter",
      verticalSize: 10,
      horizontalSize: 10,
      viewportHeight: 200,
      canScrollHorizontally: true,
      verticalTrackSize: 210,
    };
    changed(geometry);
    widget.setItems([{ prc: 100 }]);
    lumine.views.performDocumentUpdate();
    assert.equal(draw.mock.calls.at(-1).arguments[2], 210);
    assert.equal(draw.mock.calls.at(-1).arguments[0][0].y, 210);
    assert.equal(widget.element.style.height, "210px");
    geometry = { ...geometry, viewportHeight: 210, canScrollHorizontally: false };
    changed(geometry);
    lumine.views.performDocumentUpdate();
    assert.equal(draw.mock.calls.at(-1).arguments[2], 210);
    assert.equal(draw.mock.callCount(), 1);
  });

  it("releases the observer and cancels a queued paint on destruction", (t) => {
    const draw = t.mock.method(widget.canvas, "draw", () => {});
    widget.setItems([{ prc: 10 }]);
    widget.destroy();
    changed(geometry);
    lumine.views.performDocumentUpdate();
    assert.equal(subscription.dispose.mock.callCount(), 1);
    assert.equal(draw.mock.callCount(), 0);
    assert.equal(widget.element.parentNode, null);
  });
});

describe("scrollmap widget full-height gutter integration", () => {
  let fixture, container, controller, widget;

  beforeEach(async () => {
    await lumine.packages.activatePackage("marker");
    const main = (await lumine.packages.activatePackage("scrollmap")).mainModule;
    const Simplemap = main.provideScrollmapWidget();
    fixture = document.createElement("div");
    fixture.style.cssText = "position:absolute;left:30px;top:30px;width:300px;height:180px";
    container = document.createElement("div");
    container.style.cssText = "width:100%;height:100%;overflow:auto;--scrollbar-size:10px";
    const content = document.createElement("div");
    content.style.cssText = "width:900px;height:1000px";
    container.appendChild(content);
    fixture.appendChild(container);
    globalThis.attachToDOM(fixture);
    controller = lumine.scrollbars.attach(container, { layout: "gutter", policy: "always" });
    controller.write(controller.read());
    widget = new Simplemap({ scrollElement: container });
  });

  afterEach(() => {
    widget?.destroy();
    controller?.destroy();
    fixture?.remove();
  });

  for (const direction of ["ltr", "rtl"]) {
    it(`projects into the lower end of a real ${direction} gutter track with both axes visible`, (t) => {
      container.style.direction = direction;
      controller.write(controller.read());
      const draw = t.mock.method(widget.canvas, "draw");
      widget.setItems([{ prc: 99 }]);
      lumine.views.performDocumentUpdate();
      lumine.views.performDocumentUpdate();

      const geometry = lumine.scrollbars.getGeometry(container);
      const track = lumine.scrollbars.getVerticalTrack(container);
      const bounds = track.getBoundingClientRect();
      assert.equal(geometry.layout, "gutter");
      assert.equal(geometry.canScrollVertically, true);
      assert.equal(geometry.canScrollHorizontally, true);
      assert.equal(geometry.verticalTrackSize, container.clientHeight + geometry.horizontalSize);
      assert.equal(bounds.height, geometry.verticalTrackSize);
      assert.equal(bounds.bottom, container.getBoundingClientRect().bottom);
      assert.equal(widget.element.parentNode, track);
      assert.equal(widget.element.getBoundingClientRect().height, bounds.height);
      const latest = draw.mock.calls.at(-1).arguments;
      assert.equal(latest[2], bounds.height);
      assert.ok(isCloseTo(latest[0][0].y, bounds.height * 0.99));
      assert.ok(latest[0][0].y > geometry.viewportHeight);
    });
  }
});
