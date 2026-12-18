// Light/dark switch, and the latest release's version and sizes from GitHub.
(function () {
  var root = document.documentElement;
  var btn = document.querySelector("button.theme");
  var dark = function () {
    var t = root.dataset.theme;
    return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  };
  if (btn)
    btn.addEventListener("click", function () {
      var next = dark() ? "light" : "dark";
      root.dataset.theme = next;
      try {
        localStorage.setItem("theme", next);
      } catch (e) {}
    });

  var links = document.querySelectorAll("[data-asset]");
  var line = document.querySelector("[data-release-line]");
  if (!links.length && !line) return;
  fetch("https://api.github.com/repos/silvionit/mbox-viewer/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
    .then(function (r) {
      return r.ok ? r.json() : null;
    })
    .then(function (rel) {
      if (!rel || !rel.tag_name) return;
      var v = String(rel.tag_name).replace(/^v/, "");
      var date = rel.published_at ? new Date(rel.published_at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : "";
      if (line) {
        line.textContent = "";
        line.append("Version " + v + (date ? ", released " + date + ". " : ". "));
        var a = document.createElement("a");
        a.href = rel.html_url;
        a.textContent = "What's new";
        line.append(a);
      }
      links.forEach(function (link) {
        var asset = (rel.assets || []).filter(function (x) {
          return x.name === link.dataset.asset;
        })[0];
        if (!asset) return;
        link.href = asset.browser_download_url;
        var small = document.createElement("small");
        small.textContent = "Version " + v + " · " + Math.round(asset.size / 1048576) + " MB";
        link.append(small);
      });
    })
    .catch(function () {});
})();
