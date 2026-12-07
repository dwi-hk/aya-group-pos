
import { firebaseConfig, auth, db } from './firebase-config.js';

import {
  initializeApp,
  deleteApp
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js';

import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  createUserWithEmailAndPassword,
  deleteUser
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js';

import {
  ref,
  set
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-database.js';

import {
  getOnce,
  removeData
} from './store.js';

import {
  toArray,
  escapeHTML,
  formObject
} from './utils.js';


export async function renderUsers(ctx) {
  const realOwner = (
    ctx.user.role === 'owner'
    && ctx.user.uid !== 'guest'
  );

  let profiles = realOwner
    ? toArray(await getOnce('users'))
    : [];

  const draw = () => {
    const management = realOwner
      ? `<article class="card">
          <div class="toolbar">
            <div>
              <h2>Management User</h2>
              <p class="muted">
                Owner dapat membuat akun dan menentukan peran pengguna.
              </p>
            </div>
            <button id="addUser" class="primary-button">
              + User
            </button>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nama</th>
                  <th>Email</th>
                  <th>Peran</th>
                  <th>Cabang</th>
                  <th>Aksi</th>
                </tr>
              </thead>

              <tbody>
                ${profiles.map(profile => `
                  <tr>
                    <td>${escapeHTML(profile.name || '')}</td>
                    <td>${escapeHTML(profile.email || '')}</td>
                    <td>
                      <span class="badge">
                        ${escapeHTML(profile.role || '')}
                      </span>
                    </td>
                    <td>
                      ${escapeHTML(profile.branchId || 'Semua')}
                    </td>
                    <td>
                      <button
                        class="icon-button"
                        data-delete="${escapeHTML(profile.id)}"
                      >
                        Hapus
                      </button>
                    </td>
                  </tr>
                `).join('') || `
                  <tr>
                    <td colspan="5">Belum ada profil user.</td>
                  </tr>
                `}
              </tbody>
            </table>
          </div>
        </article>`
      : `<article class="card">
          <h2>Akses User</h2>
          <p class="muted">
            Daftar pengguna dan pembuatan akun hanya tersedia
            setelah login sebagai Owner Firebase.
          </p>
        </article>`;

    ctx.host.innerHTML = `
      <div class="grid two">

        <article class="card">
          <h2>Login Firebase</h2>

          <p class="muted">
            Gunakan akun Email/Password dari Firebase Authentication.
          </p>

          <form id="loginForm" class="form-grid">
            <label class="full">
              Email
              <input name="email" type="email" required>
            </label>

            <label class="full">
              Password
              <input name="password" type="password" required>
            </label>

            <button class="primary-button">
              Masuk
            </button>

            <button
              type="button"
              id="firebaseLogout"
              class="secondary-button"
            >
              Keluar Firebase
            </button>
          </form>

          <hr style="border-color:var(--line);margin:20px 0">

          <p class="muted">
            Sesi saat ini:
            ${escapeHTML(ctx.user.name || '')}
            ·
            ${escapeHTML(ctx.user.role || '')}
          </p>
        </article>

        ${management}

      </div>
    `;

    bind();
  };


  const bind = () => {
    const loginForm = document.querySelector('#loginForm');

    loginForm.onsubmit = async event => {
      event.preventDefault();

      const values = formObject(event.currentTarget);

      try {
        const credential = await signInWithEmailAndPassword(
          auth,
          values.email,
          values.password
        );

        const profile = await getOnce(
          `users/${credential.user.uid}`
        );

        ctx.setUser({
          uid: credential.user.uid,
          email: credential.user.email,
          name: profile?.name || credential.user.email,
          role: profile?.role || 'cashier',
          branchId: profile?.branchId || ''
        });

        await ctx.refreshBranches();

        ctx.notify('Login berhasil');

        await ctx.navigate('pos');

      } catch (error) {
        ctx.notify(friendlyAuth(error), 'error');
      }
    };


    document.querySelector('#firebaseLogout').onclick =
      async () => {
        try {
          await signOut(auth);

          ctx.setUser({
            uid: 'guest',
            name: 'Belum Login',
            role: 'guest'
          });

          ctx.notify('Anda sudah keluar dari Firebase');

          ctx.navigate('users', {
            force: true
          });

        } catch (error) {
          ctx.notify(friendlyAuth(error), 'error');
        }
      };


    document.querySelector('#addUser')
      ?.addEventListener('click', () => {
        userForm(ctx, async data => {

          // Pastikan sesi Firebase benar-benar milik Owner.
          await auth.authStateReady();

          if (
            !auth.currentUser
            || auth.currentUser.uid !== ctx.user.uid
            || ctx.user.role !== 'owner'
          ) {
            throw new Error(
              'Sesi Owner tidak valid. Silakan login ulang.'
            );
          }

          let secondary = null;
          let secondaryAuth = null;
          let newUser = null;

          try {
            // Gunakan aplikasi Firebase kedua agar login Owner
            // pada aplikasi utama tidak tergantikan.
            secondary = initializeApp(
              firebaseConfig,
              `secondary-${Date.now()}-${Math.random()
                .toString(36).slice(2)}`
            );

            secondaryAuth = getAuth(secondary);

            // Buat akun Authentication.
            const credential =
              await createUserWithEmailAndPassword(
                secondaryAuth,
                data.email.trim(),
                data.password
              );

            newUser = credential.user;

            const profile = {
              name: data.name.trim(),
              email: data.email.trim(),
              role: data.role,
              branchId: data.branchId.trim(),
              active: true,
              createdAt: Date.now()
            };

            // PENTING:
            // Menulis langsung ke Firebase Realtime Database.
            // Jika gagal, Firebase akan melempar error.
            // Tidak menggunakan setData() karena fungsi tersebut
            // dapat menganggap antrean lokal sebagai keberhasilan.
            await set(
              ref(
                db,
                `ayaGroupV2/users/${newUser.uid}`
              ),
              profile
            );

            // Profil berhasil tersimpan di Firebase.
            profiles.push({
              id: newUser.uid,
              ...profile
            });

            await signOut(secondaryAuth);

            draw();

            ctx.notify(
              `Akun ${profile.name} berhasil dibuat sebagai ${profile.role}.`
            );

          } catch (error) {
            let rollbackError = null;

            // Jika Auth berhasil dibuat tetapi profil gagal disimpan,
            // hapus akun Auth baru agar tidak menjadi akun yatim.
            if (newUser && secondaryAuth?.currentUser) {
              try {
                await deleteUser(secondaryAuth.currentUser);
              } catch (deleteError) {
                rollbackError = deleteError;
                console.error(
                  'Gagal membatalkan akun Authentication:',
                  deleteError
                );
              }
            }

            console.error(
              'Gagal membuat user:',
              error
            );

            if (rollbackError) {
              throw new Error(
                'Profil gagal disimpan dan akun Authentication ' +
                'juga gagal dibatalkan. Periksa Firebase Console. ' +
                'Penyebab: ' + friendlyAuth(error)
              );
            }

            throw error;

          } finally {
            if (secondaryAuth) {
              await signOut(secondaryAuth).catch(() => {});
            }

            if (secondary) {
              await deleteApp(secondary).catch(() => {});
            }
          }
        });
      });


    ctx.host.querySelector('tbody')
      ?.addEventListener('click', async event => {
        const button = event.target.closest('[data-delete]');

        if (
          button
          && confirm(
            'Hapus profil akses user? ' +
            'Akun Firebase Authentication harus dihapus ' +
            'melalui Firebase Console/Admin SDK.'
          )
        ) {
          try {
            await removeData(
              `users/${button.dataset.delete}`
            );

            profiles = profiles.filter(
              profile => profile.id !== button.dataset.delete
            );

            draw();

            ctx.notify('Profil user berhasil dihapus.');

          } catch (error) {
            ctx.notify(friendlyAuth(error), 'error');
          }
        }
      });
  };


  draw();
}


function userForm(ctx, onSave) {
  ctx.dialog(
    'Tambah User',

    `<form id="userForm" class="form-grid">

      <label>
        Nama
        <input name="name" required>
      </label>

      <label>
        Email
        <input name="email" type="email" required>
      </label>

      <label>
        Password
        <input
          name="password"
          type="password"
          minlength="6"
          required
        >
      </label>

      <label>
        Peran
        <select name="role" required>
          <option value="cashier">Kasir</option>
          <option value="supervisor">Supervisor</option>
          <option value="owner">Owner</option>
        </select>
      </label>

      <label class="full">
        ID Cabang
        <input
          name="branchId"
          placeholder="Kosongkan untuk semua cabang"
        >
      </label>

    </form>`,

    `<button
       value="cancel"
       class="secondary-button"
       id="cancelUser"
     >
       Batal
     </button>

     <button
       id="saveUser"
       class="primary-button"
     >
       Buat User
     </button>`
  );


  const saveButton = document.querySelector('#saveUser');

  saveButton.onclick = async event => {
    event.preventDefault();

    const form = document.querySelector('#userForm');

    if (!form.reportValidity()) return;

    const data = formObject(form);

    saveButton.disabled = true;
    saveButton.textContent = 'Menyimpan...';

    try {
      await onSave(data);

      // Hanya tutup jika proses benar-benar berhasil.
      document.querySelector('#appDialog')?.close();

    } catch (error) {
      ctx.notify(friendlyAuth(error), 'error');

      // Form tetap terbuka agar bisa diperbaiki.
      saveButton.disabled = false;
      saveButton.textContent = 'Buat User';

    }
  };
}


function friendlyAuth(error) {
  const code = error?.code || '';
  const message = String(error?.message || '');

  if (
    code.includes('invalid-credential')
    || code.includes('wrong-password')
    || code.includes('user-not-found')
  ) {
    return 'Email atau password salah.';
  }

  if (code.includes('email-already')) {
    return 'Email sudah terdaftar.';
  }

  if (code.includes('weak-password')) {
    return 'Password minimal 6 karakter.';
  }

  if (
    code.includes('permission-denied')
    || message.toLowerCase().includes('permission')
  ) {
    return (
      'Firebase menolak penyimpanan profil. ' +
      'Periksa Database Rules dan hak akses Owner.'
    );
  }

  if (
    message.toLowerCase().includes('network')
    || message.toLowerCase().includes('disconnected')
  ) {
    return 'Koneksi Firebase bermasalah. Periksa internet.';
  }

  return message || 'Proses autentikasi gagal.';
}
