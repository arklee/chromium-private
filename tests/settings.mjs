// Executed only on patched builds, with a disposable profile and loopback proxy.
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

// This function runs in the settings page. Do not pass credentials here.
async function operate(action, endpoint) {
  function find(root, selector) {
    const found = root.querySelector(selector);
    if (found) return found;
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) {
        const nested = find(element.shadowRoot, selector);
        if (nested) return nested;
      }
    }
  }
  async function until(check) {
    for (let i = 0; i < 100; ++i) {
      const result = check();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    throw Error('Settings control did not reach expected state: ' + action);
  }
  const panel = await until(() => find(document, '#desktopProxy'));
  const input = panel.querySelector('#desktopProxyEndpoint');
  const save = panel.querySelector('#desktopProxySave');
  const reset = panel.querySelector('#desktopProxyReset');
  await until(() => panel.querySelector('#desktopProxyStatus').textContent.trim());
  if (action === 'locked') return input.disabled && save.disabled && reset.disabled;
  if (input.disabled) return false;
  if (action === 'reset') {
    if (input.value !== endpoint || reset.disabled) return false;
    reset.click();
    return until(() => !input.disabled && !input.value && reset.disabled);
  }
  if (input.value !== '') return false;
  // A rejected draft must not replace the existing configuration.
  input.value = 'http://invalid.test:80';
  input.dispatchEvent(new Event('input'));
  await until(() => !save.disabled);
  save.click();
  await until(() => input.getAttribute('aria-invalid') === 'true');
  if (!reset.disabled) return false;
  input.value = endpoint;
  input.dispatchEvent(new Event('input'));
  await until(() => input.getAttribute('aria-invalid') === 'false');
  save.click();
  return until(() => !reset.disabled && save.disabled && input.value === endpoint);
}

export async function settingsPage(call, action, endpoint) {
  const navigation = await call('Page.navigate', {url:'chrome://settings/system'});
  assert(!navigation.errorText, navigation.errorText);
  // Wait for the new main frame before evaluating any settings actions.
  for (let i=0; i<100; ++i) {
    const page = await call('Runtime.evaluate', {expression:'location.href'}).catch(()=>null);
    if (page?.result.value === 'chrome://settings/system') {
      const expression = '(' + operate.toString() + ')(' +
          JSON.stringify(action) + ',' + JSON.stringify(endpoint) + ')';
      const r = await call('Runtime.evaluate', {expression,awaitPromise:true,returnByValue:true});
      assert.equal(r.result.value,true,r.exceptionDetails?.exception?.description || action);
      return;
    }
    await delay(75);
  }
  throw Error('Settings navigation timed out');
}
