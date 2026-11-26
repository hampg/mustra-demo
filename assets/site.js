const form = document.querySelector('#filters');

if (form) {
  const cards = [...document.querySelectorAll('.art-card')];
  const result = document.querySelector('#result');
  const normalize = value => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('hu');

  function filter() {
    const values = new FormData(form);
    const words = normalize(values.get('q').trim()).split(/\s+/);
    const facets = ['format', 'room', 'round'];
    let count = 0;
    for (const card of cards) {
      const searchable = normalize(card.dataset.title + ' ' + card.dataset.author);
      const visible = words.every(word => searchable.includes(word))
        && facets.every(key => !values.get(key) || card.dataset[key] === values.get(key));
      card.hidden = !visible;
      if (visible) count++;
    }
    result.textContent = count ? `${count} alkotás` : 'Nincs találat. Változtass a keresésen vagy a szűrőkön.';
  }

  form.addEventListener('input', filter);
  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('reset', () => requestAnimationFrame(filter));
  form.hidden = false;
}

const copy = document.querySelector('#copy-link');
if (copy) {
  const status = document.querySelector('#copy-status');
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      status.textContent = 'A hivatkozás a vágólapra került.';
    } catch {
      status.replaceChildren();
      const input = document.createElement('input');
      input.value = location.href;
      input.readOnly = true;
      input.setAttribute('aria-label', 'Az alkotás hivatkozása');
      status.append(input);
      input.focus();
      input.select();
    }
  });
}
