/**
 * LoadingBar - Shows how far along the range is while it loads and gets built
 *
 * Building happens on the page's own thread, so the caller has to stop between
 * steps for the bar to be drawn: await step() before each one.
 */
export class LoadingBar
{
  constructor()
  {
    this.root = document.getElementById('loadingPanel');
    this.fill = document.getElementById('loadingFill');
    this.text = document.getElementById('loadingText');
    this.percent = document.getElementById('loadingPercent');
    this.track = document.getElementById('loadingTrack');
    this.fraction = 0;
  }

  /** Start again from empty */
  show(text)
  {
    this.root.classList.remove('done');
    this.fill.classList.add('jump'); // Do not slide back from the last time
    this.set(0, text);
    void this.fill.offsetWidth;
    this.fill.classList.remove('jump');
  }

  set(fraction, text = null)
  {
    this.fraction = Math.min(1, Math.max(0, fraction));
    const percent = Math.round(this.fraction * 100);
    this.fill.style.transform = `scaleX(${this.fraction})`;
    this.percent.textContent = `${percent}%`;
    this.track.setAttribute('aria-valuenow', percent);
    if (text !== null) this.text.textContent = text;
  }

  /** Say what comes next, and give the browser time to draw it */
  async step(fraction, text = null)
  {
    this.set(fraction, text);
    await new Promise(resolve =>
    {
      // The timer is for hidden tabs, which draw no frames
      const timer = setTimeout(resolve, 100);
      requestAnimationFrame(() => setTimeout(() =>
      {
        clearTimeout(timer);
        resolve();
      }, 0));
    });
  }

  /** Scroll to the bar if it is off the screen */
  reveal()
  {
    const box = this.track.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) this.root.scrollIntoView(
    {
      behavior: 'smooth',
      block: 'center'
    });
  }

  hide()
  {
    this.root.classList.add('done');
  }
}
