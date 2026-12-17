// Hand-written lazy-CJS client bundle in the format served by dsh-client-modules.
// The smoke fixture is only used to prove that a package name reaches the
// authenticated __DSH_BOOT__ graph and its bundle route; it registers no UI.
window.__ModuleLoader__.load({
  id: "dsh-xixi-bot-smoke",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    function apply(ctx) {
      console.log("[dsh-xixi-bot-smoke] client applied");
    }

    exports.name = "dsh-xixi-bot-smoke-client";
    exports.inject = [];
    exports.apply = apply;
    return module.exports;
  }
});
