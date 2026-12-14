// Admin → Updates: while an update waits or runs, reload every 5 s to show its progress.
const page = document.getElementById("updates-page");
if (page?.dataset.busy === "1") setTimeout(() => location.reload(), 5000);
