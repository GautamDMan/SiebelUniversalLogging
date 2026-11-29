/*
 * perflogger.js
 * Logs START / END timings of every Siebel Open UI PM and PR method from ONE place.
 * Optionally ships the timings to the Siebel server log via the "PerfLog Service" business service.
 *
 * Load this as an application-level postload file so it runs before any PM/PR is created.
 * See PERFLOGGER_SETUP.md for setup and usage.
 *
 * Runtime switches (browser console, then reload the page):
 *   localStorage.perfLog    = "0"  -> disable everything
 *   localStorage.perfServer = "0"  -> disable server logging (console only)
 *   localStorage.perfConsole= "0"  -> disable console logging
 *   localStorage.perfMinMs  = "10" -> server gets END lines only when duration >= 10 ms
 *   localStorage.perfFilter = "Account,Contact" -> only log PM/PR whose name contains one of these
 */
if (typeof (SiebelAppFacade.PerfLogger) === "undefined") {
  SiebelJS.Namespace("SiebelAppFacade.PerfLogger");

  SiebelAppFacade.PerfLogger = (function () {

    // ---------- configuration ----------
    function ls(key, def) {
      try {
        var v = window.localStorage.getItem(key);
        return (v === null || v === undefined) ? def : v;
      } catch (e) { return def; }
    }

    var CFG = {
      enabled: ls("perfLog", "1") !== "0",
      console: ls("perfConsole", "1") !== "0",
      server: ls("perfServer", "1") !== "0",
      serviceName: "PerfLog Service",
      serviceMethod: "Log",
      minMs: parseFloat(ls("perfMinMs", "5")),   // threshold for END lines sent to the server
      flushSize: 50,                              // flush when this many lines are buffered
      flushEveryMs: 5000,                         // or at this interval
      maxBuffer: 2000,                            // safety cap, oldest lines dropped beyond this
      filter: ls("perfFilter", "").split(",").map(function (s) { return s.trim(); }).filter(Boolean),
      // methods that are called extremely often or are part of the logger's own plumbing
      skip: {
        constructor: 1, Init: 1, ExecuteMethod: 1,
        GetName: 1, Get: 1, Set: 1, GetProperty: 1, SetProperty: 1,
        AddProperty: 1, AddMethod: 1, AttachPMBinding: 1, AttachNotificationHandler: 1,
        GetPM: 1, GetPR: 1, GetRenderer: 1, GetPMName: 1, GetControl: 1, GetControls: 1,
        toString: 1, hasOwnProperty: 1, isPrototypeOf: 1, propertyIsEnumerable: 1,
        toLocaleString: 1, valueOf: 1
      }
    };

    if (!CFG.enabled) {
      return { config: CFG, flush: function () { } };
    }

    // ---------- state ----------
    var buffer = [];
    var flushing = false;
    var depth = 0;

    function viewName() {
      try { return SiebelApp.S_App.GetActiveView().GetName(); } catch (e) { return ""; }
    }

    function nameAllowed(name) {
      if (!CFG.filter.length) return true;
      for (var i = 0; i < CFG.filter.length; i++) {
        if (name.indexOf(CFG.filter[i]) !== -1) return true;
      }
      return false;
    }

    // ---------- logging ----------
    function log(type, name, method, phase, ms) {
      var indent = new Array(depth + 1).join("  ");
      var line = new Date().toISOString() + " | " + phase + " | " + indent +
        type + ":" + name + "." + method +
        (ms !== undefined ? " | " + ms + " ms" : "") +
        " | view=" + viewName();

      if (CFG.console) {
        console.log("[PERF]", line);
      }

      if (CFG.server && (phase === "START" || ms === undefined || parseFloat(ms) >= CFG.minMs)) {
        buffer.push(line);
        if (buffer.length > CFG.maxBuffer) buffer.splice(0, buffer.length - CFG.maxBuffer);
        if (buffer.length >= CFG.flushSize) flush();
      }
    }

    function flush() {
      if (!CFG.server || flushing || buffer.length === 0) return;
      flushing = true;
      var batch = buffer.splice(0, buffer.length);
      try {
        var svc = SiebelApp.S_App.GetService(CFG.serviceName);
        var ps = SiebelApp.S_App.NewPropertySet();
        ps.SetProperty("Count", String(batch.length));
        for (var i = 0; i < batch.length; i++) {
          ps.SetProperty("L" + i, batch[i]);
        }
        svc.InvokeMethod(CFG.serviceMethod, ps, {
          async: true,
          selfbusy: true,           // do not show the busy cursor for logging calls
          scope: this,
          cb: function () { flushing = false; },
          errcb: function () { flushing = false; }
        });
      } catch (e) {
        flushing = false;
        if (CFG.console) console.error("[PERF] flush failed", e);
      }
    }

    setInterval(flush, CFG.flushEveryMs);
    window.addEventListener("beforeunload", flush);

    // ---------- instrumentation ----------
    function timed(type, name, key, fn) {
      return function () {
        var t0 = performance.now();
        log(type, name, key, "START");
        depth++;
        try {
          return fn.apply(this, arguments);
        } finally {
          depth--;
          log(type, name, key, "END", (performance.now() - t0).toFixed(2));
        }
      };
    }

    function safeName(obj, type) {
      try {
        if (typeof obj.GetName === "function") {
          var n = obj.GetName();
          if (n) return n;
        }
      } catch (e) { }
      return (obj.constructor && obj.constructor.name) || type;
    }

    function instrument(obj, type) {
      if (obj.__perfWrapped) return;
      obj.__perfWrapped = true;

      var name = safeName(obj, type);
      if (!nameAllowed(name)) return;

      var seen = {};
      // walk the whole prototype chain: child PM/PR -> base classes
      for (var p = obj; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
        Object.getOwnPropertyNames(p).forEach(function (key) {
          if (seen[key] || CFG.skip[key] === 1 || key.indexOf("__perf") === 0) return;
          seen[key] = true;
          var d = Object.getOwnPropertyDescriptor(p, key);
          if (!d || typeof d.value !== "function") return; // skip getters and plain properties
          try {
            obj[key] = timed(type, name, key, d.value);
          } catch (e) { /* non-writable, ignore */ }
        });
      }
    }

    // ---------- hooks on the base classes (the "single place") ----------
    if (SiebelAppFacade.PresentationModel && SiebelAppFacade.PresentationModel.prototype) {
      var pmProto = SiebelAppFacade.PresentationModel.prototype;

      var pmInit = pmProto.Init;
      pmProto.Init = function () {
        instrument(this, "PM");
        return pmInit.apply(this, arguments);
      };

      // methods registered with AddMethod and invoked through ExecuteMethod
      var pmExec = pmProto.ExecuteMethod;
      pmProto.ExecuteMethod = function (method) {
        var name = safeName(this, "PM");
        if (!nameAllowed(name)) return pmExec.apply(this, arguments);
        var t0 = performance.now();
        log("PM", name, "ExecuteMethod:" + method, "START");
        depth++;
        try {
          return pmExec.apply(this, arguments);
        } finally {
          depth--;
          log("PM", name, "ExecuteMethod:" + method, "END", (performance.now() - t0).toFixed(2));
        }
      };
    }

    if (SiebelAppFacade.PhysicalRenderer && SiebelAppFacade.PhysicalRenderer.prototype) {
      var prInit = SiebelAppFacade.PhysicalRenderer.prototype.Init;
      SiebelAppFacade.PhysicalRenderer.prototype.Init = function () {
        instrument(this, "PR");
        return prInit.apply(this, arguments);
      };
    }

    return { config: CFG, flush: flush };
  })();
}
