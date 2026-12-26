/* Hesap ekleme / değiştirme akışı */
(function () {
  const { el, T, toast, modal, confirmDialog, go } = window.UI;
  const api = window.api;
  const State = window.State;

  /** Sol alttaki hesap düğmesine tıklayınca açılan küçük panel. */
  async function popover(anchor) {
    document.querySelectorAll('.acc-pop').forEach((n) => n.remove());
    const accounts = await api.accounts.list();

    const pop = el('div', { class: 'acc-pop' });
    const list = el('div', { class: 'acc-pop-list' });

    if (!accounts.length) {
      list.appendChild(
        el('div', {
          style: { fontSize: '12px', color: 'var(--text-3)', padding: '10px 4px', textAlign: 'center' },
          text: T('account.empty'),
        })
      );
    }

    for (const a of accounts) {
      list.appendChild(
        el(
          'button',
          {
            class: 'acc-pop-item' + (a.active ? ' on' : ''),
            onClick: async () => {
              if (!a.active) {
                await api.accounts.setActive(a.id);
                await window.UI.loadAccounts();
                window.UI.refreshRoute();
              }
              close();
            },
          },
          a.avatar ? el('img', { src: a.avatar, alt: '' }) : el('div', { class: 'ph' }),
          el(
            'span',
            { class: 'meta' },
            el('span', { class: 'nm', text: a.name }),
            el('span', { class: 'ty', text: a.type === 'microsoft' ? T('account.microsoft') : T('account.offline') })
          ),
          a.active ? el('span', { class: 'tick', html: Icons.check }) : null,
          el('span', {
            class: 'rm',
            html: Icons.trash,
            title: T('common.remove'),
            onClick: async (e) => {
              e.stopPropagation();
              const ok = await confirmDialog({
                title: T('common.remove'),
                message: T('account.removeConfirm', { name: a.name }),
                confirmText: T('common.remove'),
                danger: true,
              });
              if (!ok) return;
              await api.accounts.remove(a.id);
              await window.UI.loadAccounts();
              popover(anchor);
              window.UI.refreshRoute();
            },
          })
        )
      );
    }

    pop.appendChild(list);
    pop.appendChild(el('div', { class: 'acc-pop-sep' }));
    pop.appendChild(
      el(
        'button',
        {
          class: 'acc-pop-add',
          onClick: () => {
            close();
            open();
          },
        },
        el('span', { html: Icons.plus, style: { display: 'flex' } }),
        T('account.add')
      )
    );

    document.body.appendChild(pop);
    // rayın sağına, düğmenin hizasına yerleştir
    // Çapa da katman da aynı düzen uzayında; dönüşüm gerekmiyor.
    const r = window.UI.rectOf(anchor);
    pop.style.left = r.right + 8 + 'px';
    const h = pop.getBoundingClientRect().height;
    pop.style.top = Math.max(8, Math.min(r.bottom - h, window.UI.viewportSize().h - h - 8)) + 'px';

    function close() {
      pop.remove();
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', onKey);
    }
    function outside(e) {
      if (!pop.contains(e.target) && !anchor.contains(e.target)) close();
    }
    function onKey(e) {
      if (e.key === 'Escape') close();
    }
    setTimeout(() => {
      document.addEventListener('mousedown', outside);
      document.addEventListener('keydown', onKey);
    }, 0);
    return pop;
  }

  function bigOption(icon, title, desc, onClick) {
    return el(
      'button',
      { class: 'option-card', onClick },
      el('span', { class: 'oc-ic', html: icon }),
      el('span', { class: 'oc-body' }, el('b', { text: title }), el('span', { text: desc })),
      el('span', { class: 'oc-go', html: Icons.forward })
    );
  }

  function open() {
    const list = el('div', { class: 'row-list' });
    const m = modal({
      title: T('account.addTitle'),
      subtitle: T('account.addSubtitle'),
      body: el(
        'div',
        { style: { display: 'grid', gap: '16px' } },
        list,
        el(
          'div',
          { style: { display: 'grid', gap: '8px' } },
          bigOption(Icons.user, T('account.msOption'), T('account.msOptionHint'), () => {
            m.close();
            microsoftFlow();
          }),
          bigOption(Icons.power, T('account.offlineOption'), T('account.offlineOptionHint'), () => {
            m.close();
            offlineFlow();
          })
        )
      ),
    });
    refreshList(list);
    return m;
  }

  async function refreshList(list) {
    const accounts = await api.accounts.list();
    list.innerHTML = '';
    if (!accounts.length) {
      list.appendChild(
        el('div', {
          style: { fontSize: '12.5px', color: 'var(--text-3)', textAlign: 'center', padding: '6px' },
          text: T('account.empty'),
        })
      );
      return;
    }
    for (const a of accounts) {
      list.appendChild(
        el(
          'div',
          { class: 'row-item' },
          a.avatar ? el('img', { src: a.avatar, alt: '' }) : el('div', { class: 'ph', html: Icons.user }),
          el(
            'div',
            { class: 'info' },
            el('div', { class: 'nm', text: a.name }),
            el('div', { class: 'sub', text: a.type === 'microsoft' ? T('account.microsoft') : T('account.offline') })
          ),
          a.active
            ? el('span', { class: 'chip green', text: T('account.active') })
            : el('button', {
                class: 'btn sm',
                text: T('account.select'),
                onClick: async () => {
                  await api.accounts.setActive(a.id);
                  await window.UI.loadAccounts();
                  refreshList(list);
                },
              }),
          el('button', {
            class: 'btn icon sm ghost',
            html: Icons.trash,
            title: T('common.remove'),
            onClick: async () => {
              const ok = await confirmDialog({
                title: T('common.remove'),
                message: T('account.removeConfirm', { name: a.name }),
                confirmText: T('common.remove'),
                danger: true,
              });
              if (!ok) return;
              await api.accounts.remove(a.id);
              await window.UI.loadAccounts();
              refreshList(list);
            },
          })
        )
      );
    }
  }

  // ---------------------------------------------------------------- çevrimdışı
  function offlineFlow() {
    const input = el('input', { class: 'input', placeholder: 'Steve', maxlength: 16 });
    const err = el('div', { style: { color: 'var(--red)', fontSize: '12.5px', display: 'none' } });

    const submit = async () => {
      const name = input.value.trim();
      if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) {
        err.style.display = 'block';
        err.textContent = T('account.nameRule');
        return;
      }
      try {
        await api.accounts.addOffline(name);
        await window.UI.loadAccounts();
        m.close();
        toast(name, 'ok');
        window.UI.refreshRoute();
      } catch (e) {
        err.style.display = 'block';
        err.textContent = e.message;
      }
    };

    const m = modal({
      title: T('account.offlineOption'),
      body: el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        el('div', { class: 'field' }, el('label', { text: T('account.playerName') }), input),
        err,
        el('div', {
          style: { fontSize: '12px', color: 'var(--text-3)', lineHeight: 1.6 },
          text: T('account.offlineNote'),
        })
      ),
      footer: [
        el('button', { class: 'btn', text: T('common.cancel'), onClick: () => m.close() }),
        el('button', { class: 'btn primary', text: T('account.add'), onClick: submit }),
      ],
    });
    input.addEventListener('keydown', (e) => e.key === 'Enter' && submit());
    setTimeout(() => input.focus(), 50);
  }

  // ---------------------------------------------------------------- microsoft
  async function microsoftFlow() {
    const codeBox = el('div', {
      style: {
        fontSize: '28px',
        fontWeight: 800,
        letterSpacing: '5px',
        textAlign: 'center',
        padding: '14px',
        borderRadius: '12px',
        background: 'var(--bg)',
        border: '1px solid var(--border-strong)',
        userSelect: 'text',
        fontFamily: 'var(--mono)',
      },
      text: '...',
    });
    const status = el('div', { style: { fontSize: '12.5px', color: 'var(--text-3)', textAlign: 'center' } }, T('common.loading'));
    const extra = el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' } });

    let sessionId = null;
    let verifyUrl = 'https://www.microsoft.com/link';
    let verifyUrlComplete = verifyUrl;

    const m = modal({
      title: T('account.msOption'),
      body: el(
        'div',
        { style: { display: 'grid', gap: '14px' } },
        el('p', {
          style: { color: 'var(--text-2)', fontSize: '13px', textAlign: 'center', lineHeight: '1.6' },
          text: T('account.msStep1'),
        }),
        codeBox,
        el(
          'div',
          { style: { display: 'flex', gap: '8px', justifyContent: 'center' } },
          /* Tek düğme: kodu panoya alır ve kodu önceden doldurulmuş onay
             sayfasını açar. Eskiden kullanıcıya yalnızca microsoft.com/link
             yazıyordu; ne yapacağı belli olmadığı için akış "yükleniyor"da
             takılı kalıyordu. */
          el('button', {
            class: 'btn primary',
            html: Icons.external + `<span>${window.UI.esc(T('account.msOpenPage'))}</span>`,
            onClick: () => {
              api.app.copy(codeBox.textContent);
              api.app.openExternal(verifyUrlComplete);
              status.textContent = T('account.msWaiting');
            },
          }),
          el('button', {
            class: 'btn sm',
            html: Icons.copy + `<span>${window.UI.esc(T('account.msCopyCode'))}</span>`,
            onClick: () => {
              api.app.copy(codeBox.textContent);
              toast(T('shots.copied'), 'ok', null, 1500);
            },
          })
        ),
        el('p', {
          style: { color: 'var(--text-3)', fontSize: '12px', textAlign: 'center', lineHeight: '1.55' },
          text: T('account.msStep2'),
        }),
        status,
        extra
      ),
      onClose: () => {
        if (sessionId) api.accounts.msCancel(sessionId);
        offDone();
        offErr();
        offProg();
      },
    });

    const offDone = api.on('accounts:msDone', async (p) => {
      if (p.sessionId !== sessionId) return;
      sessionId = null;
      await window.UI.loadAccounts();
      m.close();
      toast(p.account.name, 'ok', T('boot.welcome'));
      window.UI.refreshRoute();
    });
    const offErr = api.on('accounts:msError', (p) => {
      if (p.sessionId !== sessionId) return;
      sessionId = null;
      status.textContent = p.error;
      status.style.color = 'var(--red)';
      status.style.textAlign = 'left';
      status.style.whiteSpace = 'pre-wrap';
      if (p.code === 'NO_CLIENT_ID') showClientIdHelp(extra, m);
      if (p.code === 'APP_NOT_APPROVED') {
        extra.appendChild(
          el('button', {
            class: 'btn sm primary',
            html: Icons.external + `<span>${window.UI.esc(T('settings.msReview'))}</span>`,
            onClick: () => api.app.openExternal('https://aka.ms/mce-reviewappid'),
          })
        );
        extra.appendChild(
          el('button', {
            class: 'btn sm',
            html: Icons.power + `<span>${window.UI.esc(T('account.offlineOption'))}</span>`,
            onClick: () => {
              m.close();
              offlineFlow();
            },
          })
        );
      }
    });
    const offProg = api.on('accounts:msProgress', (p) => {
      if (p.sessionId !== sessionId) return;
      status.textContent = p.stage + '...';
    });

    try {
      const dc = await api.accounts.msStart();
      sessionId = dc.sessionId;
      codeBox.textContent = dc.userCode;
      if (dc.verificationUri) verifyUrl = dc.verificationUri;
      verifyUrlComplete = dc.verificationUriComplete || verifyUrl;
      status.textContent = T('account.msWaiting');
    } catch (e) {
      codeBox.textContent = '—';
      status.textContent = e.message;
      status.style.color = 'var(--red)';
      status.style.textAlign = 'left';
      status.style.whiteSpace = 'pre-wrap';
      if (e.code === 'NO_CLIENT_ID' || /uygulama kimli|client id/i.test(e.message)) showClientIdHelp(extra, m);
    }
  }

  /**
   * Azure uygulama kimliği olmadan Microsoft girişi yapılamıyor. Kullanıcıyı
   * boş bir ekranda bırakmak yerine gideceği yerleri doğrudan veriyoruz.
   */
  function showClientIdHelp(extra, m) {
    extra.innerHTML = '';
    extra.appendChild(
      el('button', {
        class: 'btn sm primary',
        html: Icons.external + `<span>${window.UI.esc(T('account.msAzurePortal'))}</span>`,
        onClick: () => api.app.openExternal('https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'),
      })
    );
    extra.appendChild(
      el('button', {
        class: 'btn sm',
        html: Icons.external + `<span>${window.UI.esc(T('settings.msReview'))}</span>`,
        onClick: () => api.app.openExternal('https://aka.ms/mce-reviewappid'),
      })
    );
    extra.appendChild(
      el('button', {
        class: 'btn sm',
        html: Icons.settings + `<span>${window.UI.esc(T('account.msEnterId'))}</span>`,
        onClick: () => {
          m.close();
          window.Views.settings.open('account');
        },
      })
    );
    extra.appendChild(
      el('button', {
        class: 'btn sm ghost',
        html: Icons.power + `<span>${window.UI.esc(T('account.offlineOption'))}</span>`,
        onClick: () => {
          m.close();
          offlineFlow();
        },
      })
    );
  }

  window.Views.accounts = { open, popover, offlineFlow, microsoftFlow };
})();
