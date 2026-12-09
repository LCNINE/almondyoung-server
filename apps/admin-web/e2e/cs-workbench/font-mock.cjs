// Next's Google font test hook. A local fallback prevents CDN requests during this synthetic run.
module.exports = new Proxy(Object.create(null), {
  get() {
    return '@font-face { font-family: "Inter"; src: local("Arial"); font-weight: 100 900; font-style: normal; }';
  },
});
