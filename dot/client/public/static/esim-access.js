// The private link's token is after #, so it is only ever sent when the customer presses the button.
(function () {
  var get = function (id) { return document.getElementById(id); };
  var token = location.hash.slice(1);
  var open = function (id) { ['ready', 'gone', 'esim'].forEach(function (name) { get(name).hidden = name !== id; }); };
  if (!token) return open('gone');
  get('show').addEventListener('click', async function () {
    get('show').disabled = true;
    get('problem').textContent = '';
    try {
      var response = await fetch('/api/dot/esim-access', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token }) });
      if (response.status === 404) return open('gone');
      if (!response.ok) throw new Error();
      var esim = await response.json();
      history.replaceState(null, '', location.pathname);
      get('qr').src = esim.qr;
      get('code').textContent = esim.code;
      get('iccid').textContent = esim.iccid ? 'ICCID: ' + esim.iccid : '';
      get('test').hidden = !esim.test;
      get('apn').textContent = esim.apn;
      ['heading', 'iphone', 'android', 'finish'].forEach(function (name) { get(name).textContent = esim.setup[name]; });
      open('esim');
    } catch (error) {
      get('problem').textContent = 'We couldn’t load your eSIM. Your link has not been used. Please try again.';
      get('show').disabled = false;
    }
  });
  get('copy').addEventListener('click', async function () {
    try { await navigator.clipboard.writeText(get('code').textContent); get('copy').textContent = 'Copied'; } catch (error) { get('copy').textContent = 'Select the code above to copy it'; }
  });
})();
