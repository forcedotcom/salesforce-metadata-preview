(function () {
  const iframeContainer = document.getElementById('iframe-container');
  const iframe = document.getElementById('preview-frame');

  window.addEventListener('message', event => {
    const message = event.data;

    switch (message.command) {
      case 'loadPreview':
        if (iframe) {
          iframe.src = message.previewUrl;
        }

        if (iframeContainer && iframeContainer.style) {
          iframeContainer.style.display = 'block';
        }
        break;
    }
  });
})();



