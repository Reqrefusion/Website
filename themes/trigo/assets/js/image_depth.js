/*
SPDX-License-Identifier: MIT
SPDX-FileCopyrightText: 2026 FreeCAD
SPDX-FileNotice: Part of the Trigo theme for Hugo.
*/

(() => {
  const motionAllowed = matchMedia('(prefers-reduced-motion: no-preference)');
  const images = document.querySelectorAll('main [data-depth-map]:not([popover] *)');
  const states = new WeakMap();
  const visible = new Set();
  const assets = new Map();
  let pointer;
  let frame;

  function loadImage(url) {
    if (!assets.has(url)) {
      const image = new Image();
      image.src = url;
      assets.set(url, image.decode().then(() => image, () => {
        assets.delete(url);
        return null;
      }));
    }
    return assets.get(url);
  }

  function measureDepth(photo, depth) {
    const sample = document.createElement('canvas');
    sample.width = sample.height = 32;
    const context = sample.getContext('2d', { willReadFrequently: true });
    if (!context) return { near: 0.5, cutout: false };

    context.drawImage(photo, 0, 0, 32, 32);
    const original = context.getImageData(0, 0, 32, 32).data;
    context.clearRect(0, 0, 32, 32);
    context.drawImage(depth, 0, 0, 32, 32);
    const map = context.getImageData(0, 0, 32, 32).data;

    let weightedDepth = 0;
    let covered = 0;
    let transparent = 0;
    for (let i = 0; i < original.length; i += 4) {
      const weight = original[i + 3] / 255;
      weightedDepth += (map[i] / 255) * weight;
      covered += weight;
      if (weight < 0.96) transparent += 1;
    }

    return {
      near: covered ? weightedDepth / covered : 0.5,
      cutout: transparent > 32,
    };
  }

  function box(name) {
    const element = document.createElement('span');
    element.className = name;
    return element;
  }

  function picture(photo) {
    const layer = box('image-depth-layer');
    layer.style.backgroundImage = 'url(' + JSON.stringify(photo.currentSrc || photo.src) + ')';
    return layer;
  }

  function makeSurface(photo, depth, farPhoto, nearPhoto) {
    const profile = measureDepth(photo, depth);
    const view = box('image-depth-overlay');
    const plane = box('image-depth-plane');
    const layered = Boolean(farPhoto && nearPhoto);
    const background = picture(layered ? farPhoto : photo);
    const foreground = layered ? picture(nearPhoto) : null;
    view.setAttribute('aria-hidden', 'true');
    view.append(plane);
    plane.append(background);
    if (foreground) plane.append(foreground);
    // Keep the moving subject inside an opaque screenshot. Cutouts can extend past their source box.
    if (layered && !profile.cutout) plane.classList.add('image-depth-plane-clipped');
    return { view, plane, background, foreground, profile };
  }

  async function prepare(state) {
    const request = {};
    state.pending = request;
    const { image } = state;
    const data = image.dataset;
    const [photo, depth, farPhoto, nearPhoto] = await Promise.all([
      data.depthTexture
        ? loadImage(data.depthTexture)
        : image.decode().then(() => image, () => null),
      loadImage(data.depthMap),
      data.depthFar ? loadImage(data.depthFar) : null,
      data.depthNear ? loadImage(data.depthNear) : null,
    ]);
    if (state.pending !== request) return;

    state.pending = null;
    state.failed = !photo || !depth;
    if (state.failed) return;

    state.surface = makeSurface(photo, depth, farPhoto, nearPhoto);
    requestDraw();
  }

  function showOriginal(state) {
    state.image.classList.remove('image-depth-active');
    state.surface?.view.remove();
    state.position = null;
  }

  function align(surface, image, bounds) {
    const parent = image.parentElement;
    const container = parent.getBoundingClientRect();
    if (!container.width || !container.height) return false;

    const style = getComputedStyle(image);
    const scaleX = parent.offsetWidth / container.width;
    const scaleY = parent.offsetHeight / container.height;
    const fit = image instanceof SVGElement ? 'contain' : style.objectFit;
    Object.assign(surface.view.style, {
      left: (bounds.left - container.left) * scaleX - parent.clientLeft + 'px',
      top: (bounds.top - container.top) * scaleY - parent.clientTop + 'px',
      width: bounds.width * scaleX + 'px',
      height: bounds.height * scaleY + 'px',
      zIndex: style.zIndex,
    });
    surface.plane.style.borderRadius = style.borderRadius;
    for (const layer of [surface.background, surface.foreground]) {
      if (!layer) continue;
      layer.style.backgroundSize = fit === 'fill' ? '100% 100%' : fit;
      layer.style.backgroundPosition = style.objectPosition;
      layer.style.borderRadius = style.borderRadius;
    }
    return true;
  }

  function move(surface, bounds, x, y) {
    const { plane, foreground, profile } = surface;
    const reach = Math.min(33, Math.max(19, bounds.width * 0.066)) * (0.85 + 0.22 * profile.near);
    const lift = Math.min(18, reach * 0.64);
    const planeX = x * (foreground ? 5 : reach);
    const planeY = y * (foreground ? 6 : lift);
    plane.style.transform = 'perspective(1300px) translate3d(' + planeX + 'px,' + planeY
      + 'px,0) rotateX(' + y * -2.8 + 'deg) rotateY(' + x * 3 + 'deg)';

    const strength = Math.hypot(x, y);
    if (foreground) {
      // A transparent subject on its own ground layer stays in contact vertically.
      const foregroundY = profile.cutout ? 0 : y * lift * 0.7;
      foreground.style.transform = 'translate3d(' + x * (reach - 5) + 'px,' + foregroundY + 'px,0)';
    } else {
      plane.style.filter = 'drop-shadow(' + (-x * 8) + 'px ' + (4 + strength * 9)
        + 'px ' + (4 + strength * 8) + 'px rgb(20 28 39 / ' + strength * 0.2 + '))';
    }
  }

  function drawImage(state) {
    const { image } = state;
    const bounds = image.getBoundingClientRect();
    const inside = pointer.x >= bounds.left && pointer.x <= bounds.right
      && pointer.y >= bounds.top && pointer.y <= bounds.bottom;
    if (inside || image.matches(':hover') || !bounds.width || !bounds.height) {
      showOriginal(state);
      return;
    }

    const surface = state.surface;
    if (!surface) {
      if (!state.pending && !state.failed) prepare(state);
      return;
    }

    if (!align(surface, image, bounds)) return;

    const dx = pointer.x - (bounds.left + bounds.width / 2);
    const dy = pointer.y - (bounds.top + bounds.height / 2);
    const direction = Math.hypot(dx, dy);
    const gapX = Math.max(bounds.left - pointer.x, 0, pointer.x - bounds.right);
    const gapY = Math.max(bounds.top - pointer.y, 0, pointer.y - bounds.bottom);
    const distance = Math.hypot(gapX, gapY);
    // Fade in from the edge, then keep enough travel to read clearly across the page.
    const strength = (1 - Math.exp(-distance / 24)) * (0.64 + 0.36 / (1 + (distance / 375) ** 2));
    const targetX = (dx / direction) * strength;
    const targetY = (dy / direction) * strength;
    const previous = state.position ?? { x: 0, y: 0 };
    const moving = Math.hypot(targetX - previous.x, targetY - previous.y) > 0.012;
    const x = moving ? previous.x + (targetX - previous.x) * 0.23 : targetX;
    const y = moving ? previous.y + (targetY - previous.y) * 0.23 : targetY;

    if (!surface.view.isConnected) image.after(surface.view);
    if (state.position?.x !== x || state.position?.y !== y) {
      move(surface, bounds, x, y);
      state.position = { x, y };
    }
    image.classList.add('image-depth-active');
    if (moving) requestDraw();
  }

  function requestDraw() {
    if (!pointer || !motionAllowed.matches || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!pointer || !motionAllowed.matches) return;
      for (const state of visible) drawImage(state);
    });
  }

  function clearPointer() {
    pointer = undefined;
    for (const state of visible) showOriginal(state);
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const state = states.get(entry.target);
      if (entry.isIntersecting) {
        visible.add(state);
      } else {
        visible.delete(state);
        showOriginal(state);
        state.surface = null;
        state.pending = null;
        state.failed = false;
      }
    }
    requestDraw();
  });

  for (const image of images) {
    const state = { image };
    states.set(image, state);
    observer.observe(image);
    image.addEventListener('pointerenter', () => showOriginal(state));
    image.addEventListener('load', () => {
      showOriginal(state);
      state.surface = null;
      state.pending = null;
      state.failed = false;
      requestDraw();
    });
  }

  document.addEventListener('pointermove', (event) => {
    if (!motionAllowed.matches || event.pointerType !== 'mouse') {
      clearPointer();
      return;
    }
    pointer = { x: event.clientX, y: event.clientY };
    requestDraw();
  }, { passive: true });

  document.documentElement.addEventListener('pointerleave', clearPointer);
  window.addEventListener('blur', clearPointer);
  window.addEventListener('scroll', requestDraw, { passive: true });
  window.addEventListener('resize', requestDraw);
  motionAllowed.addEventListener('change', clearPointer);
})();
