const { CompositeDisposable } = require("lumine");
const toolkit = require("./toolkit");
const observeLayout = require("./observe-layout");

let warnedHubless = false;

// The same strip, for a pane that is not a text editor.
//
// A PDF page or a notebook has no screen rows, so items arrive as percentages of
// the document and the caller sets them directly. Everything else -- the marker
// classes, the style probe, the z-index ordering -- is shared with the editor
// strip, so one stylesheet styles both.
class Simplemap {
  constructor({ scrollElement = null } = {}) {
    this.items = [];
    this.styleSignature = null;
    this.drawSignature = null;
    this.drawnItems = [];
    this.destroyed = false;
    this.pendingUpdate = null;
    this.scrollElement = null;
    this.scrollSubscription = null;
    this.geometry = null;

    // The canvas machinery arrives through the marker hub. A widget consumer
    // constructs its strips long after service wiring, so the only way to land
    // here without it is an install with no `marker` package -- degrade to an
    // empty strip rather than crash the pane that asked for a widget.
    if (toolkit.MarkerCanvas) {
      this.canvas = new toolkit.MarkerCanvas({
        className: "simplemap",
        canvasClass: "scrollmap-canvas",
        resolverClass: "scrollmap-style-resolver",
        probeClass: "scrollmap-style-probe",
      });
      this.element = this.canvas.element;
    } else {
      if (!warnedHubless) {
        warnedHubless = true;
        console.warn("scrollmap: the marker package is not installed, widgets draw nothing");
      }
      this.canvas = null;
      this.element = document.createElement("div");
      this.element.className = "simplemap";
    }

    this.disposables = new CompositeDisposable(
      lumine.themes.onDidChangeVariables(() => this.updateTheme()),
      observeLayout(this.element, () => {
        this.canvas?.invalidate();
        this.styleSignature = this.drawSignature = null;
        if (this.scrollElement) this.scheduleUpdate();
        else this.drawMarkers();
      }),
    );
    if (scrollElement) this.setScrollElement(scrollElement);
  }

  // Binding is optional for existing widget consumers that own a standalone
  // rectangle. Bound maps share the core's track and geometry per scroller.
  setScrollElement(element) {
    if (this.destroyed || this.scrollElement === element) return;
    this.pendingUpdate?.dispose();
    this.pendingUpdate = null;
    this.scrollSubscription?.dispose();
    this.scrollElement = element;
    this.geometry = null;
    this.drawSignature = null;
    this.canvas?.invalidate();
    if (!element) {
      this.scrollSubscription = null;
      this.element.remove();
      return;
    }
    const track = lumine.scrollbars.getVerticalTrack(element);
    if (track) track.appendChild(this.element);
    this.scrollSubscription = lumine.scrollbars.observe(element, (geometry) => {
      this.geometry = geometry;
      this.scheduleUpdate();
    });
    this.scheduleUpdate();
  }

  scheduleUpdate() {
    if (this.destroyed || this.pendingUpdate) return;
    const element = this.scrollElement;
    const read = lumine.views.readDocument(() => {
      if (this.pendingUpdate !== read) return;
      if (element) this.geometry = lumine.scrollbars.getGeometry(element);
      const paint = lumine.views.updateDocument(() => {
        if (this.pendingUpdate !== paint) return;
        this.pendingUpdate = null;
        if (this.destroyed || this.scrollElement !== element) return;
        if (!element) {
          const width = this.element.clientWidth;
          const height = this.element.clientHeight;
          if (width > 0 && height > 0) this.#paint(width, height, true);
          return;
        }
        const track = lumine.scrollbars.getVerticalTrack(element);
        if (!track) return;
        const geometry = this.geometry;
        const height = geometry.verticalTrackSize ?? geometry.viewportHeight;
        if (this.element.parentNode !== track) track.appendChild(this.element);
        this.element.style.width = `${geometry.verticalSize}px`;
        this.element.style.height = `${height}px`;
        this.drawMarkers(geometry.verticalSize, height);
      });
      this.pendingUpdate = paint;
    });
    this.pendingUpdate = read;
  }

  setItems(items) {
    if (this.destroyed) return;
    this.items = items;
    if (this.scrollElement) this.scheduleUpdate();
    else this.drawMarkers();
  }

  update() {
    if (!this.canvas || this.destroyed) {
      return;
    }
    this.drawSignature = null;
    if (this.scrollElement) this.scheduleUpdate();
    else this.drawMarkers();
  }

  // Repaint a restyled window from within its cross-fade, and only when the
  // restyle reached the markers. See `Scrollmap.updateTheme`.
  updateTheme() {
    if (!this.canvas || this.destroyed) {
      return;
    }
    const width = this.element.clientWidth;
    const height = this.element.clientHeight;
    if (width <= 0 || height <= 0) {
      this.canvas.invalidate();
      this.styleSignature = this.drawSignature = null;
      this.scheduleUpdate();
      return;
    }
    const signature = this.canvas.signature(width, height);
    if (signature === this.styleSignature) {
      return;
    }
    this.styleSignature = signature;
    this.drawSignature = null;
    this.#paint(width, height, true);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.items = this.drawnItems = [];
    this.drawSignature = null;
    this.pendingUpdate?.dispose();
    this.pendingUpdate = null;
    this.scrollSubscription?.dispose();
    this.scrollSubscription = null;
    this.scrollElement = null;
    this.disposables.dispose();
    if (this.canvas) {
      this.canvas.destroy();
    } else {
      this.element.remove();
    }
  }

  drawMarkers(width, height) {
    if (!this.canvas || !this.element || this.destroyed) return;
    const measured = width === undefined && height === undefined;
    this.#paint(width ?? this.element.clientWidth, height ?? this.element.clientHeight, measured);
  }

  #paint(width, height, measured) {
    if (!this.canvas || this.destroyed) return;
    const ratio = this.element.ownerDocument.defaultView?.devicePixelRatio;
    const sameGeometry =
      this.drawSignature &&
      this.drawSignature[0] === width &&
      this.drawSignature[1] === height &&
      this.drawSignature[2] === ratio &&
      this.drawSignature[3] === this.element.ownerDocument;
    if (
      sameGeometry &&
      this.drawnItems.length === this.items.length &&
      this.items.every((item, index) => {
        const previous = this.drawnItems[index];
        return (
          item.prc === previous.prc &&
          item.end === previous.end &&
          item.height === previous.height &&
          item.position === previous.position &&
          item.cls === previous.cls
        );
      })
    )
      return;

    // The bound track already supplied logical dimensions. Avoid forcing
    // layout after a scroll write when the existing pixels are still valid.
    // A changed drawing still needs a visible box for its style probes.
    if (
      width <= 0 ||
      height <= 0 ||
      (!measured && (this.element.clientWidth <= 0 || this.element.clientHeight <= 0))
    ) {
      // A hide and reveal in one task can leave ResizeObserver's last size
      // unchanged. Give an unbound widget one later paint for that case; the
      // scheduled paint skips a still-hidden element without scheduling again.
      if (!this.scrollElement) this.scheduleUpdate();
      return;
    }
    if (!sameGeometry) this.canvas.invalidate();

    const regions = this.items.map((item) => {
      let className = "marker";
      if (item.position) {
        className += ` ${item.position}`;
      }
      if (item.cls) {
        className += ` ${item.cls}`;
      }
      let markerHeight = 0;
      if (item.end !== undefined) {
        markerHeight = ((item.end - item.prc) / 100) * height;
      } else if (item.height) {
        markerHeight = toolkit.resolveLength(item.height, height);
      }
      return {
        y: (item.prc / 100) * height,
        height: markerHeight,
        className,
      };
    });

    this.canvas.draw(regions, width, height);
    this.drawSignature = [width, height, ratio, this.element.ownerDocument];
    // Keep a snapshot rather than retaining the caller's mutable objects.
    this.drawnItems = this.items.map(({ prc, end, height, position, cls }) => ({
      prc,
      end,
      height,
      position,
      cls,
    }));
  }
}

module.exports = Simplemap;
