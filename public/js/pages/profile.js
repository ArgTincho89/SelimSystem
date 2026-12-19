const ProfilePage = {
  // Perfil > Apariencia: dark / light switch, saved on this device (see utils/theme.js).
  renderAppearanceSection() {
    const section = create('div', { className: 'profile-section', id: 'profile-appearance' });
    section.appendChild(create('h3', { textContent: 'Apariencia', style: { marginBottom: '12px' } }));
    const group = create('div', { className: 'theme-switch', role: 'radiogroup', 'aria-label': 'Apariencia' });
    const options = [['dark', 'Modo oscuro'], ['light', 'Modo claro']];
    const buttons = options.map(([value, label]) => create('button', {
      type: 'button',
      className: 'btn btn-secondary theme-option',
      role: 'radio',
      textContent: label,
      dataset: { theme: value },
      onClick: () => { Theme.set(value); sync(); }
    }));
    const sync = () => buttons.forEach(button => {
      const selected = button.dataset.theme === Theme.current();
      button.setAttribute('aria-checked', String(selected));
      button.classList.toggle('selected', selected);
    });
    buttons.forEach(button => group.appendChild(button));
    sync();
    section.appendChild(group);
    return section;
  },

  async render() {
    const content = $('#page-content');
    const navbar = $('#navbar');
    navbar.style.display = '';
    content.style.paddingBottom = '';

    try {
      const user = await API.auth.me();
      const restoreScroll = captureScroll(content);
      this.renderContent(content, user);
      restoreScroll();
    } catch (err) {
      content.innerHTML = `<div class="empty-state"><p>Error: ${err.message}</p></div>`;
    }
  },

  renderContent(content, user) {
    content.innerHTML = '';

    const header = create('div', { className: 'page-header' }, [
      create('h2', { className: 'page-title', textContent: 'Perfil' })
    ]);
    content.appendChild(header);

    const avatarSection = create('div', { className: 'profile-section' });
    const savedAvatar = user.photo;
    const avatarDisplay = create('div', { className: 'profile-avatar' });
    if (savedAvatar) {
      avatarDisplay.innerHTML = `<img src="${savedAvatar}" alt="Avatar" class="avatar-img">`;
    } else {
      const initials = (user.nombre || 'U').charAt(0).toUpperCase();
      avatarDisplay.innerHTML = `<div class="avatar-placeholder">${initials}</div>`;
    }
    avatarSection.appendChild(avatarDisplay);

    const avatarBtn = create('button', {
      className: 'btn btn-ghost btn-sm',
      textContent: 'Cambiar foto'
    });
    on(avatarBtn, 'click', () => {
      const fileInput = create('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
      on(fileInput, 'change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
          return showToast('La imagen no puede superar 2MB', 'error');
        }
        const reader = new FileReader();
        reader.onload = (ev) => {
          const img = new Image();
          img.onload = async () => {
            const canvas = create('canvas');
            const size = 200;
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');
            const min = Math.min(img.width, img.height);
            const sx = (img.width - min) / 2;
            const sy = (img.height - min) / 2;
            ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
            try {
              await API.auth.uploadPhoto(dataUrl);
              this.render();
              showToast('Foto actualizada');
            } catch (err) {
              showToast(err.message, 'error');
            }
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });
      fileInput.click();
    });
    avatarSection.appendChild(avatarBtn);

    if (savedAvatar) {
      const removeAvatarBtn = create('button', {
        className: 'btn btn-ghost btn-sm',
        textContent: 'Eliminar foto',
        style: { color: 'var(--danger)' }
      });
      on(removeAvatarBtn, 'click', async () => {
        const confirmed = await ConfirmDialog.confirmDelete({ title: 'Eliminar foto', message: 'Vas a eliminar tu foto de perfil. Después podés subir otra cuando quieras.' });
        if (!confirmed) return;
        try {
          await API.auth.deletePhoto();
          this.render();
          showToast('Foto eliminada');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      avatarSection.appendChild(removeAvatarBtn);
    }
    content.appendChild(avatarSection);

    const infoSection = create('div', { className: 'profile-section' });
    infoSection.appendChild(create('h3', { textContent: 'Datos de la cuenta', style: { marginBottom: '16px' } }));

    const nameRow = create('div', { className: 'profile-info-row' });
    nameRow.appendChild(create('span', { className: 'profile-info-label', textContent: 'Usuario' }));
    nameRow.appendChild(create('span', { className: 'profile-info-value', textContent: user.nombre }));
    infoSection.appendChild(nameRow);

    const emailRow = create('div', { className: 'profile-info-row' });
    emailRow.appendChild(create('span', { className: 'profile-info-label', textContent: 'Email' }));
    emailRow.appendChild(create('span', { className: 'profile-info-value', textContent: user.email }));
    infoSection.appendChild(emailRow);

    // Identity card: avatar, photo actions and account data side by side.
    avatarSection.classList.add('profile-identity-media');
    infoSection.classList.add('profile-identity-data');
    content.appendChild(create('section', { className: 'profile-identity' }, [avatarSection, infoSection]));
    // The sidebar already switches the theme on desktop; phones keep this section (compact).
    content.appendChild(this.renderAppearanceSection());
    const actionList = create('nav', { className: 'profile-actions', 'aria-label': 'Opciones de la cuenta' });
    content.appendChild(actionList);

    const logsBtn = create('button', {
      className: 'btn btn-ghost btn-full',
      textContent: 'Logs',
      id: 'profile-logs-button',
      style: { marginBottom: '12px' }
    });
    on(logsBtn, 'click', () => Router.navigate('/logs'));
    actionList.appendChild(logsBtn);

    if (user.secretaryEnabled === true) {
      const archiveBtn = create('button', {
        className: 'btn btn-ghost btn-full',
        textContent: 'Conversaciones del Secretario',
        id: 'profile-secretary-archive',
        style: { marginBottom: '12px' }
      });
      on(archiveBtn, 'click', () => this.showSecretaryArchive());
      actionList.appendChild(archiveBtn);
    }

    const accountActionsBtn = create('button', {
      className: 'btn btn-ghost btn-full',
      textContent: 'Acciones de cuenta',
      style: { marginBottom: '12px' }
    });
    on(accountActionsBtn, 'click', () => this.showAccountActionsModal());
    actionList.appendChild(accountActionsBtn);

    const logoutBtn = create('button', {
      className: 'btn btn-danger btn-full',
      textContent: 'Cerrar sesión'
    });
    on(logoutBtn, 'click', async () => {
      try {
        if (typeof SecretaryChat !== 'undefined') SecretaryChat.close(false);
        if (typeof HelpAssistant !== 'undefined') await HelpAssistant.closeBeforeLogout();
        await API.auth.logout();
        App.user = null;
        Router.navigate('/login');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    actionList.appendChild(logoutBtn);
  },

  // Archive of Secretary conversations: export as JSONL, then delete exactly the exported ones from the server.
  async showSecretaryArchive() {
    let list;
    try { list = await API.secretary.conversations(); } catch (err) { return showToast(err.message, 'error'); }
    const body = create('div', { id: 'secretary-archive' });
    const status = create('p', { role: 'status', textContent: list.length
      ? `Hay ${list.length} conversación${list.length === 1 ? '' : 'es'} guardada${list.length === 1 ? '' : 's'}.`
      : 'No hay conversaciones guardadas.' });
    body.appendChild(status);
    const items = create('ul', { className: 'secretary-archive-list' });
    list.slice(0, 50).forEach(item => items.appendChild(create('li', {
      textContent: `${formatDate(item.startedAt.slice(0, 10))} · ${item.first || '(sin mensajes)'}${item.feedback ? ` · ${item.feedback} nota${item.feedback === 1 ? '' : 's'}` : ''}`
    })));
    body.appendChild(items);

    let exported = null;
    const exportBtn = create('button', { className: 'btn btn-primary', textContent: 'Exportar', disabled: !list.length });
    const deleteBtn = create('button', { className: 'btn btn-danger', textContent: 'Borrar las exportadas', disabled: true });
    on(exportBtn, 'click', async () => {
      try {
        exported = await API.secretary.exportConversations();
        const url = URL.createObjectURL(new Blob([exported.jsonl + '\n'], { type: 'application/x-ndjson' }));
        const link = create('a', { href: url, download: `secretario-${exported.exportedAt.slice(0, 10)}.jsonl` });
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        deleteBtn.disabled = !exported.ids.length;
        status.textContent = `Exportadas ${exported.ids.length}. Revisá el archivo antes de borrarlas del servidor.`;
      } catch (err) { showToast(err.message, 'error'); }
    });
    on(deleteBtn, 'click', async () => {
      const ok = await ConfirmDialog.confirmDelete({
        title: 'Borrar conversaciones',
        message: `Se borran del servidor las ${exported.ids.length} conversaciones exportadas. No se puede deshacer.`
      });
      if (!ok) return;
      try {
        const { deleted } = await API.secretary.deleteConversations(exported.ids);
        Modal.hide();
        showToast(`Borradas ${deleted} conversaciones`);
      } catch (err) { showToast(err.message, 'error'); }
    });
    const footer = create('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
      create('button', { className: 'btn btn-ghost', textContent: 'Cerrar', onClick: () => Modal.hide() }),
      exportBtn, deleteBtn
    ]);
    Modal.show('Conversaciones del Secretario', body, { footer });
  },

  showAccountActionsModal() {
    const actions = create('div', {
      style: { display: 'flex', flexDirection: 'column', gap: '8px' }
    });

    const changeEmailOption = create('button', {
      className: 'btn btn-ghost btn-full',
      textContent: 'Cambiar email',
      id: 'account-action-change-email'
    });
    on(changeEmailOption, 'click', () => this.showChangeEmailModal());
    actions.appendChild(changeEmailOption);

    const changePwOption = create('button', {
      className: 'btn btn-ghost btn-full',
      textContent: 'Cambiar contraseña',
      id: 'account-action-change-password'
    });
    on(changePwOption, 'click', () => this.showChangePasswordModal());
    actions.appendChild(changePwOption);

    const deleteOption = create('button', {
      className: 'btn btn-danger btn-full',
      textContent: 'Eliminar mi cuenta',
      id: 'account-action-delete'
    });
    on(deleteOption, 'click', () => this.showDeleteAccountModal());
    actions.appendChild(deleteOption);

    const footer = create('div', { style: { display: 'flex', gap: '8px' } });
    footer.appendChild(create('button', {
      className: 'btn btn-ghost',
      textContent: 'Cerrar',
      onClick: () => Modal.hide()
    }));

    Modal.show('Acciones de cuenta', actions, { footer });
  },

  showChangeEmailModal() {
    const form = create('div');
    form.appendChild(create('div', { className: 'form-group', innerHTML: `
      <label>Nuevo email</label>
      <input type="email" class="form-control" id="new-email" placeholder="nuevo@email.com">
    ` }));
    form.appendChild(create('div', { className: 'form-group', innerHTML: `
      <label>Contraseña actual (para confirmar)</label>
      <input type="password" class="form-control" id="confirm-pw-email" placeholder="Tu contraseña">
    ` }));

    const footer = create('div', { style: { display: 'flex', gap: '8px' } });
    footer.appendChild(create('button', { className: 'btn btn-ghost', textContent: 'Cancelar', onClick: () => Modal.hide() }));
    footer.appendChild(create('button', { className: 'btn btn-primary', textContent: 'Guardar' }));

    on(footer.lastChild, 'click', async () => {
      const email = $('#new-email').value.trim();
      const password = $('#confirm-pw-email').value;
      if (!email) return showToast('Ingresá el nuevo email', 'error');
      if (!password) return showToast('Ingresá tu contraseña', 'error');
      try {
        const res = await API.post('/auth/change-email', { email, password });
        App.user.email = res.email;
        Modal.hide();
        showToast('Email actualizado');
        this.render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    Modal.show('Cambiar email', form, { footer });
  },

  showChangePasswordModal() {
    const form = create('div');
    form.appendChild(create('div', { className: 'form-group', innerHTML: `
      <label>Contraseña actual</label>
      <input type="password" class="form-control" id="current-pw" placeholder="Tu contraseña actual">
    ` }));
    form.appendChild(create('div', { className: 'form-group', innerHTML: `
      <label>Nueva contraseña</label>
      <input type="password" class="form-control" id="new-pw" placeholder="Mínimo 6 caracteres" minlength="6">
    ` }));
    form.appendChild(create('div', { className: 'form-group', innerHTML: `
      <label>Repetir nueva contraseña</label>
      <input type="password" class="form-control" id="repeat-pw" placeholder="Repetí la contraseña" minlength="6">
    ` }));

    const footer = create('div', { style: { display: 'flex', gap: '8px' } });
    footer.appendChild(create('button', { className: 'btn btn-ghost', textContent: 'Cancelar', onClick: () => Modal.hide() }));
    footer.appendChild(create('button', { className: 'btn btn-primary', textContent: 'Guardar' }));

    on(footer.lastChild, 'click', async () => {
      const currentPassword = $('#current-pw').value;
      const newPassword = $('#new-pw').value;
      const repeatPw = $('#repeat-pw').value;
      if (!currentPassword) return showToast('Ingresá tu contraseña actual', 'error');
      if (!newPassword || newPassword.length < 6) return showToast('La nueva contraseña debe tener al menos 6 caracteres', 'error');
      if (newPassword !== repeatPw) return showToast('Las contraseñas no coinciden', 'error');
      try {
        await API.post('/auth/change-password', { currentPassword, newPassword });
        Modal.hide();
        showToast('Contraseña actualizada');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    Modal.show('Cambiar contraseña', form, { footer });
  },

  showDeleteAccountModal() {
    const form = create('div');
    form.appendChild(create('p', {
      textContent: 'Esta acción es irreversible. Se eliminarán tu cuenta y todos tus datos (transacciones, categorías y metas).'
    }));

    const confirmGroup = create('div', { className: 'form-group' });
    confirmGroup.appendChild(create('label', {
      textContent: 'Escribí ELIMINAR para confirmar'
    }));
    const confirmInput = create('input', {
      className: 'form-control',
      type: 'text',
      id: 'delete-account-confirm',
      placeholder: 'ELIMINAR'
    });
    confirmGroup.appendChild(confirmInput);
    form.appendChild(confirmGroup);

    const footer = create('div', { style: { display: 'flex', gap: '8px' } });
    footer.appendChild(create('button', {
      className: 'btn btn-ghost',
      textContent: 'Cancelar',
      onClick: () => Modal.hide()
    }));
    const confirmBtn = create('button', {
      className: 'btn btn-danger',
      textContent: 'Eliminar mi cuenta'
    });
    footer.appendChild(confirmBtn);

    on(confirmBtn, 'click', async () => {
      const value = $('#delete-account-confirm').value.trim();
      if (value !== 'ELIMINAR') {
        return showToast('Escribí ELIMINAR para confirmar', 'error');
      }
      try {
        await API.delete('/auth/account');
        Modal.hide();
        App.user = null;
        showToast('Cuenta eliminada');
        Router.navigate('/login');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    Modal.show('Eliminar mi cuenta', form, { footer });
  }
};
