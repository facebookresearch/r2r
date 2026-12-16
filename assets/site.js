(function () {
  "use strict";

  const bibtex = document.getElementById("bibtex-text");

  const copy = document.getElementById("bibtex-copy");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(bibtex.textContent);
      copy.textContent = "Copied";
    } catch (error) {
      const range = document.createRange();
      range.selectNodeContents(bibtex);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copy.textContent = "Press Ctrl/Cmd+C";
    }
    setTimeout(() => { copy.textContent = "Copy"; }, 1600);
  });
})();
