import './style.css';

const app = document.querySelector<HTMLDivElement>('#app');
if (app) {
  app.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand">
          <img src="./icon.svg" alt="" />
          <span>Jiddah Stamp</span>
        </div>
      </header>
      <main class="main-area">
        <section class="card">
          <h2>Ready</h2>
          <p>Offline digital date stamp workspace initialized.</p>
        </section>
      </main>
    </div>
  `;
}
