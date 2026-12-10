/* nogon. — small page runtime for the exported site (templates + state) */
(function () {
  'use strict';
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var BOOL_PROPS = { checked: 1, selected: 1, disabled: 1 };
  var EVENTS = ['click', 'input', 'change', 'submit', 'pointerdown', 'pointerup'];
  var comp = null, root = null, tree = null, queued = false, mounted = false;

  function DCLogic() { this.state = {}; this.props = {}; }
  DCLogic.prototype.setState = function (p, cb) {
    if (typeof p === 'function') p = p(this.state, this.props);
    if (p) this.state = Object.assign({}, this.state, p);
    schedule(cb);
  };
  DCLogic.prototype.forceUpdate = function (cb) { schedule(cb); };
  window.DCLogic = DCLogic;

  var cbs = [];
  function schedule(cb) {
    if (cb) cbs.push(cb);
    if (queued || !mounted) return;
    queued = true;
    Promise.resolve().then(function () {
      queued = false;
      render();
      var list = cbs; cbs = [];
      list.forEach(function (f) { try { f(); } catch (e) { console.error(e); } });
    });
  }

  /* ---------- values ---------- */
  function lookup(path, scopes) {
    path = path.trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    var parts = path.split('.'), head = parts[0], v, found = false;
    for (var i = scopes.length - 1; i >= 0; i--) {
      var s = scopes[i];
      if (s && Object.prototype.hasOwnProperty.call(s, head)) { v = s[head]; found = true; break; }
    }
    if (!found) return undefined;
    for (var j = 1; j < parts.length; j++) { if (v == null) return undefined; v = v[parts[j]]; }
    return v;
  }
  var HOLE = /\{\{([^}]*)\}\}/g;
  function whole(str) { var m = /^\{\{([^}]*)\}\}$/.exec(str); return m ? m[1] : null; }
  function interp(str, scopes) {
    if (str.indexOf('{{') < 0) return str;
    var w = whole(str);
    if (w !== null) return lookup(w, scopes);
    return str.replace(HOLE, function (_, p) { var v = lookup(p, scopes); return v == null ? '' : String(v); });
  }

  /* ---------- template → virtual nodes ---------- */
  function build(nodes, scopes, out, svg) {
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (typeof n === 'string') {
        if (n.indexOf('{{') < 0) { out.push(n); continue; }
        var parts = n.split(HOLE);
        var txt = '';
        for (var k = 0; k < parts.length; k++) {
          if (k % 2 === 0) txt += parts[k];
          else { var v = lookup(parts[k], scopes); txt += (v == null || v === false) ? '' : String(v); }
        }
        out.push(txt);
        continue;
      }
      var tag = n[0], attrs = n[1], kids = n[2];
      if (tag === 'sc-if') {
        if (interp(attrs.value || '', scopes)) build(kids, scopes, out, svg);
        continue;
      }
      if (tag === 'sc-for') {
        var list = interp(attrs.list || '', scopes), as = attrs.as || 'item';
        if (list && list.length) {
          for (var q = 0; q < list.length; q++) {
            var sc = {}; sc[as] = list[q];
            build(kids, scopes.concat([sc]), out, svg);
          }
        }
        continue;
      }
      var isSvg = svg || tag === 'svg';
      var a = {}, h = {};
      for (var name in attrs) {
        if (name.indexOf('hint-placeholder') === 0) continue;
        var raw = attrs[name], val = interp(raw, scopes);
        if (/^on[A-Z]/.test(name)) { if (typeof val === 'function') h[name.slice(2).toLowerCase()] = val; continue; }
        a[name] = val;
      }
      var ch = [];
      if (tag === 'style' || tag === 'script') ch = kids.slice();
      else build(kids, scopes, ch, isSvg && tag !== 'foreignObject');
      out.push({ t: tag, a: a, h: h, c: ch, s: isSvg });
    }
    return out;
  }

  /* ---------- virtual nodes → DOM ---------- */
  function setAttr(el, name, val, isSvg) {
    if (name === 'value' && !isSvg && 'value' in el) {
      var s = val == null ? '' : String(val);
      if (el.value !== s) el.value = s;
      if (el.tagName === 'OPTION') el.setAttribute('value', s);
      return;
    }
    if (BOOL_PROPS[name] && !isSvg) {
      var on = val === true || val === 'true' || val === '' || val === name;
      el[name] = on;
      if (on) el.setAttribute(name, ''); else el.removeAttribute(name);
      return;
    }
    if (val === false || val == null) {
      if (/^(aria-|data-)/.test(name) && val === false) el.setAttribute(name, 'false');
      else el.removeAttribute(name);
      return;
    }
    if (val === true) { el.setAttribute(name, /^(aria-|data-)/.test(name) ? 'true' : ''); return; }
    if (typeof val === 'object' || typeof val === 'function') return;
    el.setAttribute(name, String(val));
  }
  function create(v) {
    if (typeof v === 'string') return document.createTextNode(v);
    var el = v.s ? document.createElementNS(SVG_NS, v.t) : document.createElement(v.t);
    el.__h = v.h;
    var valueAttr;
    for (var k in v.a) { if (k === 'value') { valueAttr = true; continue; } setAttr(el, k, v.a[k], v.s); }
    if (v.t === 'style' || v.t === 'script') el.textContent = v.c.join('');
    else { var kids = v.c.map(create); kids.forEach(function (c) { el.appendChild(c); }); el.__k = kids; }
    if (valueAttr) setAttr(el, 'value', v.a.value, v.s);
    el.__v = v;
    return el;
  }
  function same(o, n) {
    if (typeof o === 'string' || typeof n === 'string') return typeof o === typeof n;
    return o.t === n.t && o.s === n.s;
  }
  function patchEl(el, o, n) {
    el.__h = n.h;
    var k;
    for (k in o.a) if (!(k in n.a)) { if (k === 'value') setAttr(el, k, '', n.s); else el.removeAttribute(k); }
    if (n.t === 'style' || n.t === 'script') {
      var t = n.c.join(''); if (o.c.join('') !== t) el.textContent = t;
    } else {
      el.__k = patchKids(el, el.__k || [], o.c, n.c);
    }
    for (k in n.a) {
      if (k === 'value') { if (n.a[k] !== o.a[k] || String(n.a[k] == null ? '' : n.a[k]) !== el.value) setAttr(el, k, n.a[k], n.s); continue; }
      if (BOOL_PROPS[k] && !n.s) { setAttr(el, k, n.a[k], n.s); continue; }
      if (n.a[k] !== o.a[k]) setAttr(el, k, n.a[k], n.s);
    }
    el.__v = n;
  }
  function patchKids(parent, nodes, oldV, newV) {
    var out = [], i;
    for (i = 0; i < newV.length; i++) {
      var o = oldV[i], n = newV[i], d = nodes[i];
      if (o === undefined || !d) {
        var c = create(n);
        var ref = null;
        for (var r = i; r < nodes.length; r++) if (nodes[r] && nodes[r].parentNode === parent) { ref = nodes[r]; break; }
        parent.insertBefore(c, ref); out.push(c); continue;
      }
      if (!same(o, n)) {
        var c2 = create(n);
        if (d.parentNode === parent) parent.replaceChild(c2, d); else parent.appendChild(c2);
        out.push(c2); continue;
      }
      if (typeof n === 'string') { if (d.nodeValue !== n) d.nodeValue = n; out.push(d); continue; }
      patchEl(d, o, n); out.push(d);
    }
    for (; i < nodes.length; i++) if (nodes[i] && nodes[i].parentNode === parent) parent.removeChild(nodes[i]);
    return out;
  }

  var prevV = [], rootNodes = [];
  function render() {
    var vals;
    try { vals = comp.renderVals() || {}; } catch (e) { console.error(e); return; }
    var next = build(tree, [vals], [], false);
    if (!mounted) {
      rootNodes = next.map(create);
      rootNodes.forEach(function (c) { root.appendChild(c); });
    } else {
      rootNodes = patchKids(root, rootNodes, prevV, next);
    }
    prevV = next;
  }

  function dispatch(e) {
    var type = e.type, node = e.target;
    if (type === 'submit') e.preventDefault();
    while (node && node !== document) {
      var h = node.__h;
      if (h && h[type]) {
        try { h[type].call(comp, e); } catch (err) { console.error(err); }
        if (e.cancelBubble) break;
      }
      node = node.parentNode;
    }
  }

  window.DC = {
    boot: function (Cls) {
      tree = JSON.parse(document.getElementById('dc-tree').textContent);
      root = document.body;
      comp = new Cls();
      if (!comp.state) comp.state = {};
      if (!comp.props) comp.props = {};
      render();
      mounted = true;
      EVENTS.forEach(function (t) { document.addEventListener(t, dispatch); });
      if (typeof comp.componentDidMount === 'function') { try { comp.componentDidMount(); } catch (e) { console.error(e); } }
      window.addEventListener('pagehide', function () { if (typeof comp.componentWillUnmount === 'function') { try { comp.componentWillUnmount(); } catch (e) {} } });
      if (location.hash) { var t = document.getElementById(decodeURIComponent(location.hash.slice(1))); if (t) t.scrollIntoView(); }
    }
  };
})();
