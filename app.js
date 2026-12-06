(() => {
  "use strict";

  const STORAGE_KEY = "foliodesk_library_v1";
  const THEME_STORAGE_KEY = "foliodesk_theme_v3";
  const SUPABASE_STORAGE_KEY = "foliodesk_supabase_v1";
  const LEGACY_AUTH_SESSION_KEY = "foliodesk_auth_session_v1";
  const PIN_SESSION_KEY = "foliodesk_pin_session_v1";
  const VALID_THEMES = ["british-library", "violet", "midnight", "sapphire", "burgundy", "emerald"];

  const COVER_BUCKET = "book-covers";

  const state = {
    books: [],
    members: [],
    loans: [],
    verifiedBookIds: [],
    selectedBookIds: [],
    darsMembersSeeded: false,
    unlocked: false,
    pendingCoverFile: null,
    pendingCoverPreviewUrl: "",
    sort: { key: "accessionNo", dir: "asc" },
    activeModalBookId: null,
    supabase: { url: "", key: "", connected: false, hasCoverColumn: false },
  };

  // ---------- Utilities ----------
  const $ = (id) => document.getElementById(id);

  function uid(prefix = "id") {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return `${prefix}_${window.crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function escapeHtml(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function todayISO(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return d.toISOString().slice(0, 10);
  }

  function showToast(message) {
    const toast = $("toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => toast.classList.remove("show"), 2600);
  }

  function showError(el, msg) {
    if (!msg) {
      el.textContent = "";
      el.hidden = true;
      return;
    }
    el.textContent = msg;
    el.hidden = false;
  }

  function normalizeIsbn(raw) {
    return String(raw || "").replace(/[-\s]/g, "").toUpperCase();
  }

  function isValidIsbn(raw) {
    const clean = normalizeIsbn(raw);
    if (!clean) return true; // optional field
    return /^(?:\d{9}[\dX]|\d{13})$/.test(clean);
  }

  function nextCode(items, field, prefix, padLen) {
    let maxNum = 0;
    const regex = new RegExp(`^${prefix}-?(\\d+)$`, "i");
    for (const item of items) {
      const m = String(item[field] || "").trim().match(regex);
      if (m) {
        const num = parseInt(m[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
    const next = maxNum + 1;
    return `${prefix}-${String(next).padStart(padLen, "0")}`;
  }

  const DARS_DEFAULT_MEMBERS = [
    "RASHID",
    "AJMAL",
    "BADHUSHA",
    "SHIBIL",
    "ZIYAD",
    "ADNAN",
    "SINAN KP",
    "MUBARIS",
    "ANEES",
    "RISHAN",
    "HISAN",
    "SINAN CA",
    "ADHIL CMR",
    "SHAMMAS",
    "FASEEH",
    "MUSTHAF CMR",
    "SHAMIL",
    "SAFWAN",
    "MISHAB",
    "MUSTHAFA PP",
    "SHAHEEM",
  ];

  // ---------- Persistence (Supabase Only — No Local Data Store) ----------
  function saveState() {
    const status = $("storage-status");
    if (status) {
      status.textContent = "Supabase Only";
    }
  }

  function loadState() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (_) {
      // Ignore storage cleanup errors
    }
    state.books = [];
    state.members = [];
    state.loans = [];
    state.verifiedBookIds = [];
  }

  // ---------- Derived Helpers ----------
  function getActiveLoansForBook(bookId) {
    return state.loans.filter((l) => l.bookId === bookId && !l.returnedAt).length;
  }

  function getActiveLoansForMember(memberId) {
    return state.loans.filter((l) => l.memberId === memberId && !l.returnedAt).length;
  }

  function getAvailableCopies(book) {
    return Math.max(0, (Number(book.copies) || 0) - getActiveLoansForBook(book.id));
  }

  function isLoanOverdue(loan) {
    if (loan.returnedAt) return false;
    return loan.dueDate < todayISO(0);
  }

  // ---------- Navigation Tabs ----------
  function setupTabs() {
    const tabs = document.querySelectorAll(".nav-tab");
    const panels = document.querySelectorAll(".tab-panel");
    tabs.forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        tabs.forEach((t) => t.classList.toggle("active", t === btn));
        panels.forEach((p) => p.classList.toggle("active", p.id === `tab-${target}`));
        if (target === "circulation") {
          populateLoanSelects();
        }
      });
    });
  }

  // ---------- Summary & Badges ----------
  function renderStats() {
    const totalTitles = state.books.length;
    const totalCopies = state.books.reduce((sum, b) => sum + (Number(b.copies) || 0), 0);
    const activeLoans = state.loans.filter((l) => !l.returnedAt).length;
    const availableCopies = Math.max(0, totalCopies - activeLoans);
    const totalMembers = state.members.length;

    $("stat-titles").textContent = totalTitles;
    $("stat-copies").textContent = totalCopies;
    $("stat-available").textContent = availableCopies;
    $("stat-issued").textContent = activeLoans;
    $("stat-members").textContent = totalMembers;

    $("nav-books-count").textContent = totalTitles;
    $("nav-available-count").textContent = availableCopies;
    $("nav-loans-count").textContent = activeLoans;
    $("nav-members-count").textContent = totalMembers;
    const availPct = totalCopies > 0 ? Math.round((availableCopies / totalCopies) * 100) : 0;
    const rateEl = $("nav-analytics-rate");
    if (rateEl) rateEl.textContent = `${availPct}%`;

    const heroSummary = $("hero-summary-text");
    if (heroSummary) {
      heroSummary.textContent = `${totalTitles} title${totalTitles === 1 ? "" : "s"} cataloged · ${availableCopies} available on shelf · ${totalMembers} members`;
    }
  }

  // ---------- Book Entry & Catalog ----------
  function isSafeImageUrl(url) {
    const val = String(url || "").trim();
    return /^(https?:\/\/|blob:|data:image\/)/i.test(val);
  }

  function clearPendingCoverFile() {
    if (state.pendingCoverPreviewUrl && state.pendingCoverPreviewUrl.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(state.pendingCoverPreviewUrl);
      } catch (_) {}
    }
    state.pendingCoverFile = null;
    state.pendingCoverPreviewUrl = "";
    const fileInput = $("book-cover-file");
    if (fileInput) fileInput.value = "";
  }

  function setCoverPreview(src) {
    const img = $("book-cover-preview-img");
    const placeholder = $("book-cover-placeholder");
    const removeBtn = $("btn-remove-cover");
    const chooseBtn = $("btn-choose-cover");
    const safeSrc = isSafeImageUrl(src) ? String(src).trim() : "";

    if (img && placeholder) {
      if (safeSrc) {
        img.src = safeSrc;
        img.hidden = false;
        placeholder.hidden = true;
      } else {
        img.removeAttribute("src");
        img.hidden = true;
        placeholder.hidden = false;
      }
    }
    if (removeBtn) removeBtn.hidden = !safeSrc;
    if (chooseBtn) chooseBtn.textContent = safeSrc ? "Change Photo" : "Upload Photo";
  }

  function resizeCoverImageFile(file) {
    if (!file || file.type === "image/gif") return Promise.resolve(file);
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onerror = () => resolve(file);
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => resolve(file);
        img.onload = () => {
          try {
            const maxDim = 800;
            const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
            const targetW = Math.max(1, Math.round(img.width * scale));
            const targetH = Math.max(1, Math.round(img.height * scale));
            const canvas = document.createElement("canvas");
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              resolve(file);
              return;
            }
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, targetW, targetH);
            ctx.drawImage(img, 0, 0, targetW, targetH);
            canvas.toBlob(
              (blob) => resolve(blob && blob.size > 0 ? blob : file),
              "image/jpeg",
              0.84
            );
          } catch (_) {
            resolve(file);
          }
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  function resetBookForm({ keepRapidFocus = false } = {}) {
    const form = $("book-form");
    form.reset();
    clearPendingCoverFile();
    $("book-cover-url").value = "";
    setCoverPreview("");
    $("book-edit-id").value = "";
    $("form-heading").textContent = "New Book Entry";
    $("btn-save-book").textContent = "Save Book Record";
    $("btn-cancel-edit").hidden = true;
    $("btn-delete-editing-book").hidden = true;
    showError($("book-form-error"), "");

    $("book-accession").value = nextCode(state.books, "accessionNo", "LIB", 4);
    if (keepRapidFocus && $("rapid-entry-toggle").checked) {
      $("book-title").focus();
    } else {
      $("book-accession").focus();
    }
  }

  const DARS_SECTIONS = [
    { code: "A", name: "ചരിത്ര പഠനം" },
    { code: "B", name: "പഠനം" },
    { code: "C", name: "ആദർശ പഠനം" },
    { code: "D", name: "മത പഠനം" },
    { code: "E", name: "പ്രാസ്ഥാനികം" },
    { code: "F", name: "മനഃ ശാസ്ത്രം" },
    { code: "G", name: "പാരഗ്" },
    { code: "H", name: "കഥ, നോവൽ, കവിത" },
    { code: "I", name: "കർമ്മ ശാസ്ത്രം, ഫതാവാ" },
    { code: "J", name: "ഉപന്യാസം, പ്രസംഗം, പ്രബന്ധം" },
    { code: "K", name: "ബാല സാഹിത്യം" },
    { code: "L", name: "ഇംഗ്ലീഷ്" },
    { code: "M", name: "റഫറൻസ്" },
    { code: "N", name: "ഖുർആൻ ഹദീസ് പഠനം" },
    { code: "O", name: "ആത്മകഥ" },
    { code: "P", name: "ബൈത്തുകൾ, ഗാനം" },
    { code: "Q", name: "ടെക്നോളജി" },
    { code: "R", name: "ഭാഷാ പഠനം" },
    { code: "S", name: "ഹാസ്യം" },
    { code: "T", name: "യാത്രാ വിവരണം" },
    { code: "U", name: "ശാസ്ത്രം" },
    { code: "V", name: "സാമ്പത്തികം" },
    { code: "W", name: "ബോധന രീതി" },
    { code: "X", name: "രാഷ്ട്രീയം" },
  ];

  const SECTION_NAME_BY_CODE = Object.fromEntries(DARS_SECTIONS.map((s) => [s.code, s.name]));
  const SECTION_CODE_BY_NAME = Object.fromEntries(DARS_SECTIONS.map((s) => [s.name.toLowerCase(), s.code]));
  const LETTER_CATEGORIES = Array.from({ length: 25 }, (_, i) => String.fromCharCode(65 + i)); // A to Y

  function populateLetterCategorySelects() {
    const formSelect = $("book-letter-category");
    if (formSelect && formSelect.options.length <= 1) {
      formSelect.innerHTML =
        `<option value="">Select Section</option>` +
        LETTER_CATEGORIES.map((c) => {
          const sName = SECTION_NAME_BY_CODE[c];
          return `<option value="${c}">${sName ? `${c} — ${escapeHtml(sName)}` : c}</option>`;
        }).join("");
    }
    const datalist = $("category-suggestions");
    if (datalist) {
      datalist.innerHTML = DARS_SECTIONS
        .map((s) => `<option value="${escapeHtml(s.name)}"></option>`)
        .join("");
    }
    const catalogFilter = $("filter-letter-category");
    if (catalogFilter && catalogFilter.options.length <= 1) {
      catalogFilter.innerHTML =
        `<option value="">All Sections (A–Y)</option>` +
        LETTER_CATEGORIES.map((c) => {
          const sName = SECTION_NAME_BY_CODE[c];
          return `<option value="${c}">${sName ? `${c} — ${escapeHtml(sName)}` : `Section ${c}`}</option>`;
        }).join("");
    }
    const checkupFilter = $("checkup-letter-filter");
    if (checkupFilter && checkupFilter.options.length <= 1) {
      checkupFilter.innerHTML =
        `<option value="">All Sections (A–Y)</option>` +
        LETTER_CATEGORIES.map((c) => {
          const sName = SECTION_NAME_BY_CODE[c];
          return `<option value="${c}">${sName ? `${c} — ${escapeHtml(sName)}` : `Section ${c}`}</option>`;
        }).join("");
    }
  }

  function startEditBook(bookId) {
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return;
    const rawCat = String(book.category || "").trim();
    const inferredCode = book.letterCategory || (SECTION_NAME_BY_CODE[rawCat.toUpperCase()] ? rawCat.toUpperCase() : "");
    const resolvedName = SECTION_NAME_BY_CODE[rawCat.toUpperCase()] || rawCat;

    $("book-edit-id").value = book.id;
    $("book-accession").value = book.accessionNo || "";
    $("book-title").value = book.title || "";
    $("book-letter-category").value = inferredCode;
    $("book-category").value = resolvedName;
    $("book-author").value = book.author || "";
    $("book-publisher").value = book.publisher || "";
    clearPendingCoverFile();
    $("book-cover-url").value = book.coverUrl || "";
    setCoverPreview(book.coverUrl || "");

    $("form-heading").textContent = `Edit: ${book.accessionNo}`;
    $("btn-save-book").textContent = "Update Record";
    $("btn-cancel-edit").hidden = false;
    $("btn-delete-editing-book").hidden = false;
    showError($("book-form-error"), "");

    document.querySelector('.nav-tab[data-tab="entry"]').click();
    $("book-title").focus();
  }

  function duplicateBook(bookId) {
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return;
    startEditBook(bookId);
    $("book-edit-id").value = "";
    $("book-accession").value = nextCode(state.books, "accessionNo", "LIB", 4);
    $("form-heading").textContent = "New Book Entry (Duplicated)";
    $("btn-save-book").textContent = "Save Book Record";
    $("btn-cancel-edit").hidden = true;
    $("btn-delete-editing-book").hidden = true;
    showToast("Loaded fields as a new entry with next Book Number.");
  }

  async function handleBookSubmit(e) {
    e.preventDefault();
    const errBox = $("book-form-error");
    const editId = $("book-edit-id").value.trim();

    const accessionNo = $("book-accession").value.trim();
    const title = $("book-title").value.trim();
    const category = $("book-category").value.trim();
    const letterCategory = $("book-letter-category").value;
    const author = $("book-author").value.trim();
    const publisher = $("book-publisher").value.trim();
    let coverUrl = $("book-cover-url").value.trim();

    if (!accessionNo) {
      showError(errBox, "Book Number is required.");
      $("book-accession").focus();
      return;
    }
    if (!title) {
      showError(errBox, "Book Name is required.");
      $("book-title").focus();
      return;
    }
    if (!category) {
      showError(errBox, "Section Name is required.");
      $("book-category").focus();
      return;
    }
    if (coverUrl && !isSafeImageUrl(coverUrl)) {
      showError(errBox, "Cover Photo URL must start with http:// or https://.");
      $("book-cover-url").focus();
      return;
    }

    const duplicateAcc = state.books.find(
      (b) => b.accessionNo.toLowerCase() === accessionNo.toLowerCase() && b.id !== editId
    );
    if (duplicateAcc) {
      showError(errBox, `Book Number "${accessionNo}" already exists (${duplicateAcc.title}).`);
      $("book-accession").focus();
      return;
    }

    const saveBtn = $("btn-save-book");
    const prevBtnText = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = state.pendingCoverFile ? "Uploading Cover..." : "Saving...";
    showError(errBox, "");

    try {
      if (editId) {
        const idx = state.books.findIndex((b) => b.id === editId);
        if (idx !== -1) {
          const prevCoverUrl = state.books[idx].coverUrl || "";
          if (state.pendingCoverFile) {
            coverUrl = await uploadBookCoverToStorage(editId, state.pendingCoverFile);
          }
          const updatedBook = {
            ...state.books[idx],
            accessionNo,
            title,
            category,
            letterCategory,
            author,
            publisher,
            coverUrl,
            copies: Math.max(1, Number(state.books[idx].copies) || 1),
            updatedAt: new Date().toISOString(),
          };
          await sbUpsertBook(updatedBook);
          if (prevCoverUrl && prevCoverUrl !== coverUrl) {
            deleteBookCoverFromStorage(prevCoverUrl);
          }
          state.books[idx] = updatedBook;
          saveState();
          renderAll();
          resetBookForm({ keepRapidFocus: false });
          showToast(`Updated "${title}" in Supabase`);
        }
        return;
      }

      const newId = uid("bk");
      if (state.pendingCoverFile) {
        coverUrl = await uploadBookCoverToStorage(newId, state.pendingCoverFile);
      }

      const newBook = {
        id: newId,
        accessionNo,
        title,
        category,
        letterCategory,
        author,
        publisher,
        coverUrl,
        copies: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await sbUpsertBook(newBook);
      state.books.unshift(newBook);
      saveState();
      renderAll();
      resetBookForm({ keepRapidFocus: true });
      showToast(`Saved "${title}" (${accessionNo}) to Supabase`);
    } catch (err) {
      showError(errBox, `Could not save to Supabase: ${err.message}`);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = $("book-edit-id").value ? "Update Record" : "Save Book Record";
    }
  }

  function updateCatalogSelectionUi(filteredList = getFilteredSortedBooks()) {
    const validIds = new Set(state.books.map((b) => b.id));
    state.selectedBookIds = state.selectedBookIds.filter((id) => validIds.has(id));
    const selectedSet = new Set(state.selectedBookIds);

    const delSelBtn = $("btn-delete-selected-books");
    const selCountEl = $("selected-books-count");
    const delAllBtn = $("btn-delete-all-books");
    const selectAllCb = $("catalog-select-all");

    if (selCountEl) selCountEl.textContent = String(selectedSet.size);
    if (delSelBtn) delSelBtn.hidden = selectedSet.size === 0;
    if (delAllBtn) delAllBtn.disabled = state.books.length === 0;

    if (selectAllCb) {
      if (filteredList.length === 0) {
        selectAllCb.checked = false;
        selectAllCb.indeterminate = false;
        selectAllCb.disabled = true;
      } else {
        const visibleSelected = filteredList.filter((b) => selectedSet.has(b.id)).length;
        selectAllCb.disabled = false;
        selectAllCb.checked = visibleSelected === filteredList.length;
        selectAllCb.indeterminate = visibleSelected > 0 && visibleSelected < filteredList.length;
      }
    }
  }

  async function deleteBooksByIds(bookIds, { deleteAll = false } = {}) {
    const validIdSet = new Set(state.books.map((b) => b.id));
    const targetIds = Array.from(new Set(bookIds)).filter((id) => validIdSet.has(id));
    if (targetIds.length === 0) return false;

    const targetSet = new Set(targetIds);
    const activeLoansCount = state.loans.filter(
      (l) => !l.returnedAt && targetSet.has(l.bookId)
    ).length;

    let promptMsg = "";
    if (targetIds.length === 1) {
      const book = state.books.find((b) => b.id === targetIds[0]);
      promptMsg = activeLoansCount > 0
        ? `"${book.title}" (${book.accessionNo}) has ${activeLoansCount} active loan(s). Delete this book and its loan history from Supabase?`
        : `Delete "${book.title}" (${book.accessionNo}) from Supabase?`;
    } else if (deleteAll || targetIds.length === state.books.length) {
      promptMsg = activeLoansCount > 0
        ? `Delete ALL ${targetIds.length} book records and ${activeLoansCount} active loan(s) from Supabase? Members will stay intact.`
        : `Delete ALL ${targetIds.length} book records from Supabase? Members will stay intact.`;
    } else {
      promptMsg = activeLoansCount > 0
        ? `Delete ${targetIds.length} selected book record(s) and ${activeLoansCount} active loan(s) from Supabase?`
        : `Delete ${targetIds.length} selected book record(s) from Supabase?`;
    }

    if (!confirm(promptMsg)) return false;

    try {
      updateCloudStatusUi("syncing", "Deleting...");
      const deletedCoverUrls = state.books
        .filter((b) => targetSet.has(b.id) && b.coverUrl)
        .map((b) => b.coverUrl);

      if (deleteAll || targetIds.length === state.books.length) {
        await sbRequest("library_books?id=neq.__none__", { method: "DELETE" });
      } else {
        for (let i = 0; i < targetIds.length; i += 50) {
          const chunk = targetIds.slice(i, i + 50).map((id) => encodeURIComponent(id)).join(",");
          await sbRequest(`library_books?id=in.(${chunk})`, { method: "DELETE" });
        }
      }

      if (deletedCoverUrls.length > 0) {
        Promise.allSettled(deletedCoverUrls.map((u) => deleteBookCoverFromStorage(u)));
      }

      state.books = state.books.filter((b) => !targetSet.has(b.id));
      state.loans = state.loans.filter((l) => !targetSet.has(l.bookId));
      state.verifiedBookIds = state.verifiedBookIds.filter((id) => !targetSet.has(id));
      state.selectedBookIds = state.selectedBookIds.filter((id) => !targetSet.has(id));

      if (targetSet.has($("book-edit-id").value)) {
        resetBookForm();
      }
      if (targetSet.has(state.activeModalBookId)) {
        state.activeModalBookId = null;
        if ($("book-detail-modal").open) $("book-detail-modal").close();
      }

      saveState();
      renderAll();
      updateCloudStatusUi("connected", "Online");
      showToast(
        targetIds.length === 1
          ? "Book record deleted from Supabase."
          : `Deleted ${targetIds.length} book records from Supabase.`
      );
      return true;
    } catch (err) {
      updateCloudStatusUi("error", "Supabase Error");
      showToast(`Delete failed: ${err.message}`);
      return false;
    }
  }

  async function deleteBook(bookId) {
    return deleteBooksByIds([bookId]);
  }

  function renderCategoryFilterOptions() {
    const select = $("filter-category");
    const current = select.value;
    const categories = Array.from(
      new Set(state.books.map((b) => b.category).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));

    select.innerHTML = `<option value="">All Section Names</option>` +
      categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
    if (categories.includes(current)) {
      select.value = current;
    }
  }

  function getFilteredSortedBooks() {
    const q = $("catalog-search").value.trim().toLowerCase();
    const cat = $("filter-category").value;
    const letterCat = $("filter-letter-category").value;
    const availFilter = $("filter-availability").value;

    const filtered = state.books.filter((b) => {
      if (cat && b.category !== cat) return false;
      if (letterCat && b.letterCategory !== letterCat) return false;
      const avail = getAvailableCopies(b);
      if (availFilter === "available" && avail <= 0) return false;
      if (availFilter === "issued" && avail > 0) return false;

      if (!q) return true;
      const haystack = [
        b.accessionNo,
        b.title,
        b.author,
        b.publisher,
        b.category,
        b.letterCategory,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    const { key, dir } = state.sort;
    filtered.sort((a, b) => {
      let va = a[key] ?? "";
      let vb = b[key] ?? "";
      if (key === "copies") {
        va = Number(va) || 0;
        vb = Number(vb) || 0;
        return dir === "asc" ? va - vb : vb - va;
      }
      const cmp = String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: "base" });
      return dir === "asc" ? cmp : -cmp;
    });

    return filtered;
  }

  function renderCatalog() {
    renderCategoryFilterOptions();
    const list = getFilteredSortedBooks();
    const tbody = $("catalog-tbody");
    const empty = $("catalog-empty");
    const summary = $("catalog-filter-summary");

    summary.textContent =
      list.length === state.books.length
        ? `Showing all ${state.books.length} record${state.books.length === 1 ? "" : "s"}`
        : `Showing ${list.length} of ${state.books.length} records`;

    document.querySelectorAll("#catalog-table th.sortable").forEach((th) => {
      th.classList.remove("sort-asc", "sort-desc");
      if (th.dataset.sort === state.sort.key) {
        th.classList.add(state.sort.dir === "asc" ? "sort-asc" : "sort-desc");
      }
    });

    if (list.length === 0) {
      tbody.innerHTML = "";
      empty.hidden = false;
      updateCatalogSelectionUi(list);
      renderDashboardShowcase(list);
      return;
    }

    empty.hidden = true;
    const selectedSet = new Set(state.selectedBookIds);
    tbody.innerHTML = list
      .map((book) => {
        const avail = getAvailableCopies(book);
        const total = Math.max(1, Number(book.copies) || 1);
        const statusClass = avail > 0 ? "pill-green" : "pill-amber";
        const statusText = total === 1
          ? (avail > 0 ? "Available" : "Issued")
          : (avail > 0 ? `${avail}/${total} Avail.` : `0/${total} Issued`);

        return `
          <tr>
            <td class="checkbox-col">
              <input type="checkbox" class="table-check book-select-checkbox" data-book-select-id="${escapeHtml(book.id)}" ${selectedSet.has(book.id) ? "checked" : ""} aria-label="Select ${escapeHtml(book.title)}" />
            </td>
            <td><span class="mono">${escapeHtml(book.accessionNo)}</span></td>
            <td>
              <div class="table-book-cell">
                ${isSafeImageUrl(book.coverUrl) ? `<img class="table-cover-thumb" src="${escapeHtml(book.coverUrl)}" alt="" loading="lazy" data-action="view" data-id="${escapeHtml(book.id)}" />` : ""}
                <div class="cell-title" data-action="view" data-id="${escapeHtml(book.id)}">${escapeHtml(book.title)}</div>
              </div>
            </td>
            <td>${escapeHtml(book.author || "—")}</td>
            <td>${escapeHtml(book.publisher || "—")}</td>
            <td>${book.letterCategory ? `<span class="pill pill-neutral mono">${escapeHtml(book.letterCategory)}</span>` : `<span class="cell-sub">—</span>`}</td>
            <td><span class="pill pill-neutral">${escapeHtml(book.category)}</span></td>
            <td><span class="pill ${statusClass}">${statusText}</span></td>
            <td class="actions-col">
              <div class="row-actions">
                <button type="button" class="action-btn" data-action="edit" data-id="${escapeHtml(book.id)}">Edit</button>
                <button type="button" class="action-btn danger" data-action="delete" data-id="${escapeHtml(book.id)}">Del</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    updateCatalogSelectionUi(list);
    renderDashboardShowcase(list);
  }

  const SPINE_PALETTES = [
    "linear-gradient(135deg, #6d3be7 0%, #4c1d95 100%)",
    "linear-gradient(135deg, #0ea5e9 0%, #1d4ed8 100%)",
    "linear-gradient(135deg, #f59e0b 0%, #b45309 100%)",
    "linear-gradient(135deg, #10b981 0%, #047857 100%)",
    "linear-gradient(135deg, #ec4899 0%, #9d174d 100%)",
    "linear-gradient(135deg, #6366f1 0%, #312e81 100%)",
  ];

  function getPaletteForText(text) {
    let hash = 0;
    const str = String(text || "");
    for (let i = 0; i < str.length; i++) {
      hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
    }
    return SPINE_PALETTES[hash % SPINE_PALETTES.length];
  }

  function getInitials(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  function renderDashboardShowcase(filteredList) {
    const strip = $("book-covers-strip");
    const showcaseCount = $("showcase-count");
    const authorsStrip = $("authors-strip");
    const clearAuthorBtn = $("btn-clear-author-filter");
    const recentList = $("recent-books-list");

    const source = filteredList.length > 0 ? filteredList : state.books;
    const cards = source.slice(0, 6);
    if (showcaseCount) {
      showcaseCount.textContent = `${state.books.length} book${state.books.length === 1 ? "" : "s"}`;
    }

    if (strip) {
      if (cards.length === 0) {
        strip.innerHTML = `<div class="cell-sub">Add books to see cover cards here.</div>`;
      } else {
        strip.innerHTML = cards
          .map((book) => {
            const avail = getAvailableCopies(book);
            const gradient = getPaletteForText(book.category || book.title);
            const badge = book.letterCategory ? `Cat ${escapeHtml(book.letterCategory)}` : escapeHtml(book.category);
            const hasCover = isSafeImageUrl(book.coverUrl);
            return `
              <div class="cover-tile" data-showcase-view="${escapeHtml(book.id)}" title="${escapeHtml(book.title)}">
                <div class="cover-spine${hasCover ? " has-photo" : ""}" style="background:${gradient}">
                  ${hasCover ? `<img class="cover-img" src="${escapeHtml(book.coverUrl)}" alt="${escapeHtml(book.title)}" loading="lazy" />` : ""}
                  <span class="cover-code">${escapeHtml(book.accessionNo)}</span>
                  <span class="cover-cat">${badge}</span>
                </div>
                <div class="cover-title">${escapeHtml(book.title)}</div>
                <div class="cover-author">${escapeHtml(book.author || `Section ${book.letterCategory || "A"}`)}</div>
                <span class="pill ${avail > 0 ? "pill-green" : "pill-amber"}">${avail > 0 ? "Available" : "Issued"}</span>
              </div>
            `;
          })
          .join("");
      }
    }

    if (authorsStrip) {
      const currentQuery = $("catalog-search").value.trim().toLowerCase();
      const authors = Array.from(
        new Set(state.books.map((b) => String(b.author || "").trim()).filter(Boolean))
      ).slice(0, 10);

      if (clearAuthorBtn) {
        clearAuthorBtn.hidden = !currentQuery;
      }

      if (authors.length === 0) {
        authorsStrip.innerHTML = `<span class="cell-sub">Authors appear here once books are cataloged.</span>`;
      } else {
        authorsStrip.innerHTML = authors
          .map((author) => {
            const isActive = currentQuery === author.toLowerCase();
            const bg = getPaletteForText(author);
            return `
              <button type="button" class="author-chip ${isActive ? "active" : ""}" data-author-filter="${escapeHtml(author)}" title="${escapeHtml(author)}">
                <span class="author-avatar" style="background:${bg}">${escapeHtml(getInitials(author))}</span>
                <span class="author-label">${escapeHtml(author)}</span>
              </button>
            `;
          })
          .join("");
      }
    }

    if (recentList) {
      const latest = state.books.slice(0, 4);
      if (latest.length === 0) {
        recentList.innerHTML = `<div class="cell-sub">No recent book entries yet.</div>`;
      } else {
        recentList.innerHTML = latest
          .map((book) => {
            const bg = getPaletteForText(book.accessionNo);
            const hasCover = isSafeImageUrl(book.coverUrl);
            return `
              <div class="recent-item" data-recent-view="${escapeHtml(book.id)}">
                <div class="recent-badge${hasCover ? " has-photo" : ""}" style="background:${bg}">${hasCover ? `<img src="${escapeHtml(book.coverUrl)}" alt="" loading="lazy" />` : escapeHtml(book.letterCategory || book.accessionNo.slice(-2))}</div>
                <div class="recent-info">
                  <div class="recent-title">${escapeHtml(book.title)}</div>
                  <div class="recent-sub">${escapeHtml(book.accessionNo)}${book.author ? ` &middot; ${escapeHtml(book.author)}` : ""}</div>
                </div>
              </div>
            `;
          })
          .join("");
      }
    }
  }

  // ---------- Code-39 Barcode SVG Generator ----------
  const CODE39_MAP = {
    "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn",
    "4": "nnnwwnnnw", "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw",
    "8": "wnnwnnwnn", "9": "nnwwnnwnn", "A": "wnnnnwnnw", "B": "nnwnnwnnw",
    "C": "wnwnnwnnn", "D": "nnnnwwnnw", "E": "wnnnwwnnn", "F": "nnwnwwnnn",
    "G": "nnnnnwwnw", "H": "wnnnnwwnn", "I": "nnwnnwwnn", "J": "nnnnwwwnn",
    "K": "wnnnnnnww", "L": "nnwnnnnww", "M": "wnwnnnnwn", "N": "nnnnwnnww",
    "O": "wnnnwnnwn", "P": "nnwnwnnwn", "Q": "nnnnnnwww", "R": "wnnnnnwwn",
    "S": "nnwnnnwwn", "T": "nnnnwnwwn", "U": "wwnnnnnnw", "V": "nwwnnnnnw",
    "W": "wwwnnnnnn", "X": "nwnnwnnnw", "Y": "wwnnwnnnn", "Z": "nwwnwnnnn",
    "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "*": "nwnnwnwnn",
    "$": "nwnwnwnnn", "/": "nwnwnnnwn", "+": "nwnnnwnwn", "%": "nnnwnwnwn",
  };

  function generateCode39Svg(rawText) {
    const clean = String(rawText || "")
      .toUpperCase()
      .replace(/[^0-9A-Z\-. $/+%]/g, "");
    if (!clean) return "";
    const full = `*${clean}*`;
    const narrow = 2;
    const wide = 5;
    const gap = 2;
    const height = 46;
    let x = 8;
    const bars = [];

    for (let c = 0; c < full.length; c++) {
      const pattern = CODE39_MAP[full[c]] || CODE39_MAP["-"];
      for (let i = 0; i < pattern.length; i++) {
        const w = pattern[i] === "w" ? wide : narrow;
        if (i % 2 === 0) {
          bars.push(`<rect x="${x}" y="4" width="${w}" height="${height}" fill="#111" />`);
        }
        x += w;
      }
      x += gap;
    }
    const totalWidth = x + 6;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${height + 8}" width="${totalWidth}" height="${height + 8}" role="img" aria-label="Barcode for ${escapeHtml(clean)}">${bars.join("")}</svg>`;
  }

  function openBookModal(bookId) {
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return;
    state.activeModalBookId = bookId;
    $("modal-book-title").textContent = book.title;
    const avail = getAvailableCopies(book);
    const total = Math.max(1, Number(book.copies) || 1);
    const fields = [
      ["Book Number", book.accessionNo],
      ["Book Name", book.title],
      ["Section", book.letterCategory || "—"],
      ["Section Name", book.category],
      ["Author", book.author || "—"],
      ["Publisher", book.publisher || "—"],
      ["Status", avail > 0 ? `Available (${avail}/${total})` : "Issued Out"],
    ];

    const gridHtml = `<div class="detail-grid">${fields
      .map(
        ([k, v]) =>
          `<div class="detail-label">${escapeHtml(k)}</div><div class="detail-value">${escapeHtml(v)}</div>`
      )
      .join("")}</div>`;

    $("modal-book-body").innerHTML = isSafeImageUrl(book.coverUrl)
      ? `<div class="modal-book-hero">
           <div class="modal-cover-frame">
             <img src="${escapeHtml(book.coverUrl)}" alt="${escapeHtml(book.title)} cover" />
           </div>
           ${gridHtml}
         </div>`
      : gridHtml;

    const svg = generateCode39Svg(book.accessionNo);
    $("modal-barcode-box").innerHTML = `
      <div class="barcode-label-inst">Madinul Uloom Dars Library</div>
      ${svg}
      <div class="barcode-label-code">${escapeHtml(book.accessionNo)}</div>
    `;

    $("book-detail-modal").showModal();
  }

  function printBookBarcodeLabel(bookId) {
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return;
    const svg = generateCode39Svg(book.accessionNo);
    const win = window.open("", "_blank", "width=420,height=300");
    if (!win) {
      showToast("Pop-up blocked. Allow pop-ups to print barcode label.");
      return;
    }
    win.document.write(`<!DOCTYPE html>
<html><head><title>Barcode Label - ${escapeHtml(book.accessionNo)}</title>
<style>
  body { font-family: Georgia, serif; display: grid; place-items: center; min-height: 100vh; margin: 0; }
  .sticker { border: 1px solid #333; padding: 12px 18px; text-align: center; width: 280px; }
  .inst { font-size: 12px; font-weight: 700; margin-bottom: 4px; }
  .title { font-family: sans-serif; font-size: 11px; color: #333; margin-bottom: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .code { font-family: Consolas, monospace; font-size: 12px; letter-spacing: 2px; margin-top: 2px; }
  .call { font-family: Consolas, monospace; font-size: 10px; color: #555; margin-top: 3px; }
</style></head>
<body>
  <div class="sticker">
    <div class="inst">Madinul Uloom Dars</div>
    <div class="title">${escapeHtml(book.title)}</div>
    ${svg}
    <div class="code">${escapeHtml(book.accessionNo)}</div>
    ${book.callNo ? `<div class="call">${escapeHtml(book.callNo)}</div>` : ""}
  </div>
  <script>window.onload = function(){ window.print(); };</script>
</body></html>`);
    win.document.close();
  }

  // ---------- Members ----------
  function resetMemberForm() {
    $("member-form").reset();
    $("member-edit-id").value = "";
    $("member-form-heading").textContent = "Register Member";
    $("btn-save-member").textContent = "Save Member";
    $("btn-cancel-member-edit").hidden = true;
    showError($("member-form-error"), "");
    $("member-code").value = nextCode(state.members, "memberCode", "MEM", 3);
  }

  function startEditMember(memberId) {
    const m = state.members.find((x) => x.id === memberId);
    if (!m) return;
    $("member-edit-id").value = m.id;
    $("member-code").value = m.memberCode;
    $("member-type").value = m.type || "Student";
    $("member-name").value = m.name;
    $("member-phone").value = m.phone || "";
    $("member-email").value = m.email || "";
    $("member-department").value = m.department || "";
    $("member-form-heading").textContent = `Edit: ${m.memberCode}`;
    $("btn-save-member").textContent = "Update Member";
    $("btn-cancel-member-edit").hidden = false;
    showError($("member-form-error"), "");
    $("member-name").focus();
  }

  async function handleMemberSubmit(e) {
    e.preventDefault();
    const errBox = $("member-form-error");
    const editId = $("member-edit-id").value.trim();

    const memberCode = $("member-code").value.trim();
    const type = $("member-type").value;
    const name = $("member-name").value.trim();
    const phone = $("member-phone").value.trim();
    const email = $("member-email").value.trim();
    const department = $("member-department").value.trim();

    if (!memberCode) {
      showError(errBox, "Member ID is required.");
      $("member-code").focus();
      return;
    }
    if (!name) {
      showError(errBox, "Full Name is required.");
      $("member-name").focus();
      return;
    }

    const dup = state.members.find(
      (m) => m.memberCode.toLowerCase() === memberCode.toLowerCase() && m.id !== editId
    );
    if (dup) {
      showError(errBox, `Member ID "${memberCode}" already belongs to ${dup.name}.`);
      return;
    }

    const btn = $("btn-save-member");
    btn.disabled = true;
    btn.textContent = "Saving...";
    showError(errBox, "");

    try {
      if (editId) {
        const idx = state.members.findIndex((m) => m.id === editId);
        if (idx !== -1) {
          const updatedMember = {
            ...state.members[idx],
            memberCode,
            type,
            name,
            phone,
            email,
            department,
          };
          await sbUpsertMember(updatedMember);
          state.members[idx] = updatedMember;
          saveState();
          renderAll();
          resetMemberForm();
          showToast(`Updated member "${name}" in Supabase`);
        }
        return;
      }

      const newMember = {
        id: uid("mem"),
        memberCode,
        type,
        name,
        phone,
        email,
        department,
        createdAt: new Date().toISOString(),
      };
      await sbUpsertMember(newMember);
      state.members.unshift(newMember);
      saveState();
      renderAll();
      resetMemberForm();
      showToast(`Registered member "${name}" in Supabase`);
    } catch (err) {
      showError(errBox, `Could not save member to Supabase: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = $("member-edit-id").value ? "Update Member" : "Save Member";
    }
  }

  async function deleteMember(memberId) {
    const member = state.members.find((m) => m.id === memberId);
    if (!member) return;
    if (getActiveLoansForMember(memberId) > 0) {
      showToast("Cannot delete member with unreturned books.");
      return;
    }
    if (!confirm(`Delete member "${member.name}" (${member.memberCode}) from Supabase?`)) return;
    try {
      await sbDeleteRecord("library_members", memberId);
      state.members = state.members.filter((m) => m.id !== memberId);
      if ($("member-edit-id").value === memberId) resetMemberForm();
      saveState();
      renderAll();
      showToast(`Deleted member "${member.name}" from Supabase`);
    } catch (err) {
      showToast(`Delete failed: ${err.message}`);
    }
  }

  function renderMembers() {
    const q = $("member-search").value.trim().toLowerCase();
    const list = state.members.filter((m) => {
      if (!q) return true;
      return [m.memberCode, m.name, m.type, m.phone, m.email, m.department]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });

    const tbody = $("members-tbody");
    const empty = $("members-empty");

    if (list.length === 0) {
      tbody.innerHTML = "";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    tbody.innerHTML = list
      .map((m) => {
        const active = getActiveLoansForMember(m.id);
        return `
          <tr>
            <td class="mono">${escapeHtml(m.memberCode)}</td>
            <td>
              <strong>${escapeHtml(m.name)}</strong>
              <div class="cell-sub">${escapeHtml(m.type || "Member")}</div>
            </td>
            <td>
              <div>${escapeHtml(m.phone || "—")}</div>
              <div class="cell-sub">${escapeHtml(m.email || "")}</div>
            </td>
            <td>${escapeHtml(m.department || "—")}</td>
            <td class="num">${active}</td>
            <td class="actions-col">
              <div class="row-actions">
                <button type="button" class="action-btn" data-member-action="edit" data-id="${escapeHtml(m.id)}">Edit</button>
                <button type="button" class="action-btn danger" data-member-action="delete" data-id="${escapeHtml(m.id)}">Del</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  // ---------- Circulation (Issue / Return) ----------
  function populateLoanSelects() {
    const bookSelect = $("loan-book");
    const memberSelect = $("loan-member");
    const availableBooks = state.books.filter((b) => getAvailableCopies(b) > 0);

    bookSelect.innerHTML =
      `<option value="">-- Choose an available book (${availableBooks.length}) --</option>` +
      availableBooks
        .map(
          (b) =>
            `<option value="${escapeHtml(b.id)}">${escapeHtml(b.accessionNo)} — ${escapeHtml(
              b.title
            )} (${getAvailableCopies(b)} avail.)</option>`
        )
        .join("");

    memberSelect.innerHTML =
      `<option value="">-- Choose a member (${state.members.length}) --</option>` +
      state.members
        .map(
          (m) =>
            `<option value="${escapeHtml(m.id)}">${escapeHtml(m.memberCode)} — ${escapeHtml(m.name)}</option>`
        )
        .join("");

    if (!$("loan-issue-date").value) $("loan-issue-date").value = todayISO(0);
    if (!$("loan-due-date").value) $("loan-due-date").value = todayISO(14);
  }

  async function handleLoanSubmit(e) {
    e.preventDefault();
    const errBox = $("loan-form-error");
    const bookId = $("loan-book").value;
    const memberId = $("loan-member").value;
    const issueDate = $("loan-issue-date").value;
    const dueDate = $("loan-due-date").value;
    const remarks = $("loan-remarks").value.trim();

    if (!bookId) {
      showError(errBox, "Please select an available book.");
      return;
    }
    if (!memberId) {
      showError(errBox, "Please select a member.");
      return;
    }
    if (!issueDate || !dueDate || dueDate < issueDate) {
      showError(errBox, "Due Date must be on or after the Issue Date.");
      return;
    }

    const book = state.books.find((b) => b.id === bookId);
    if (!book || getAvailableCopies(book) <= 0) {
      showError(errBox, "Selected book has no available copies left.");
      return;
    }

    showError(errBox, "");
    const newLoan = {
      id: uid("ln"),
      bookId,
      memberId,
      issueDate,
      dueDate,
      remarks,
      returnedAt: null,
      createdAt: new Date().toISOString(),
    };

    try {
      await sbUpsertLoan(newLoan);
      state.loans.unshift(newLoan);
      saveState();
      $("loan-remarks").value = "";
      renderAll();
      showToast(`Issued "${book.title}" (saved to Supabase)`);
    } catch (err) {
      showError(errBox, `Could not save loan to Supabase: ${err.message}`);
    }
  }

  async function returnLoan(loanId) {
    const loan = state.loans.find((l) => l.id === loanId);
    if (!loan || loan.returnedAt) return;
    const updatedLoan = { ...loan, returnedAt: todayISO(0) };
    try {
      await sbUpsertLoan(updatedLoan);
      loan.returnedAt = updatedLoan.returnedAt;
      saveState();
      renderAll();
      showToast("Book marked as returned in Supabase.");
    } catch (err) {
      showToast(`Return update failed: ${err.message}`);
    }
  }

  function renderLoans() {
    const q = $("loan-search").value.trim().toLowerCase();
    const filter = $("filter-loan-status").value;

    const rows = state.loans.filter((loan) => {
      const overdue = isLoanOverdue(loan);
      if (filter === "active" && loan.returnedAt) return false;
      if (filter === "overdue" && !overdue) return false;
      if (filter === "returned" && !loan.returnedAt) return false;

      if (!q) return true;
      const book = state.books.find((b) => b.id === loan.bookId);
      const member = state.members.find((m) => m.id === loan.memberId);
      const text = [
        book?.accessionNo,
        book?.title,
        member?.memberCode,
        member?.name,
        loan.remarks,
      ]
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });

    const tbody = $("loans-tbody");
    const empty = $("loans-empty");

    if (rows.length === 0) {
      tbody.innerHTML = "";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    tbody.innerHTML = rows
      .map((loan) => {
        const book = state.books.find((b) => b.id === loan.bookId);
        const member = state.members.find((m) => m.id === loan.memberId);
        const overdue = isLoanOverdue(loan);

        let badge = `<span class="pill pill-amber">Issued</span>`;
        if (loan.returnedAt) {
          badge = `<span class="pill pill-green">Returned ${escapeHtml(loan.returnedAt)}</span>`;
        } else if (overdue) {
          badge = `<span class="pill pill-red">Overdue</span>`;
        }

        return `
          <tr>
            <td>
              <span class="mono">${escapeHtml(book?.accessionNo || "—")}</span>
              <div><strong>${escapeHtml(book?.title || "Unknown Book")}</strong></div>
              ${loan.remarks ? `<div class="cell-sub">${escapeHtml(loan.remarks)}</div>` : ""}
            </td>
            <td>
              <div>${escapeHtml(member?.name || "Unknown Member")}</div>
              <div class="cell-sub mono">${escapeHtml(member?.memberCode || "")}</div>
            </td>
            <td class="mono">${escapeHtml(loan.issueDate)}</td>
            <td class="mono">${escapeHtml(loan.dueDate)}</td>
            <td>${badge}</td>
            <td class="actions-col">
              ${
                loan.returnedAt
                  ? `<span class="cell-sub">Closed</span>`
                  : `<button type="button" class="action-btn primary" data-loan-return="${escapeHtml(loan.id)}">Return</button>`
              }
            </td>
          </tr>
        `;
      })
      .join("");
  }

  // ---------- Import / Export ----------
  const CSV_COLUMNS = [
    { key: "accessionNo", label: "Book Number" },
    { key: "title", label: "Book Name" },
    { key: "category", label: "Book Section" },
    { key: "letterCategory", label: "Category" },
    { key: "author", label: "Author" },
    { key: "publisher", label: "Publisher" },
    { key: "coverUrl", label: "Cover URL" },
  ];

  function csvEscape(val) {
    const str = String(val ?? "");
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportCSV() {
    if (state.books.length === 0) {
      showToast("No books to export yet.");
      return;
    }
    const header = CSV_COLUMNS.map((c) => csvEscape(c.label)).join(",");
    const lines = state.books.map((b) => CSV_COLUMNS.map((c) => csvEscape(b[c.key])).join(","));
    downloadFile(`madinul-uloom-dars-catalog-${todayISO(0)}.csv`, [header, ...lines].join("\r\n"), "text/csv;charset=utf-8");
    showToast(`Exported ${state.books.length} books to CSV.`);
  }

  function exportJSON() {
    const payload = {
      exportedAt: new Date().toISOString(),
      books: state.books,
      members: state.members,
      loans: state.loans,
    };
    downloadFile(`madinul-uloom-dars-backup-${todayISO(0)}.json`, JSON.stringify(payload, null, 2), "application/json");
    showToast("Downloaded full JSON backup.");
  }

  function parseCSV(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          cell += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(cell);
        cell = "";
      } else if (ch === "\r" && next === "\n") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
      } else {
        cell += ch;
      }
    }
    if (cell.length > 0 || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }
    return rows.filter((r) => r.some((v) => v.trim() !== ""));
  }

  function handleImportFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const content = String(reader.result || "");
        if (file.name.toLowerCase().endsWith(".json")) {
          const parsed = JSON.parse(content);
          if (!Array.isArray(parsed.books)) throw new Error("Invalid JSON backup format.");
          if (!confirm(`Import ${parsed.books.length} books from JSON into Supabase?`)) {
            return;
          }
          const importedBooks = parsed.books;
          const importedMembers = Array.isArray(parsed.members) ? parsed.members : [];
          const importedLoans = Array.isArray(parsed.loans) ? parsed.loans : [];
          await pushCollectionsToSupabase(importedBooks, importedMembers, importedLoans);
          await pullFromSupabase({ silent: true });
          resetBookForm();
          resetMemberForm();
          showToast(`Imported ${importedBooks.length} books to Supabase.`);
          return;
        }

        // CSV import merges books into Supabase catalog
        const rows = parseCSV(content);
        if (rows.length < 2) throw new Error("CSV file has no data rows.");
        const headers = rows[0].map((h) => h.trim().toLowerCase());
        const findCol = (...names) => headers.findIndex((h) => names.includes(h));

        const idxTitle = findCol("book name", "title", "book title");
        const idxAuthor = findCol("author", "author(s)", "authors");
        if (idxTitle === -1 || idxAuthor === -1) {
          throw new Error('CSV must include "Book Name" and "Author" columns.');
        }

        const toAdd = [];
        const usedAcc = new Set(state.books.map((b) => b.accessionNo.toLowerCase()));
        for (let r = 1; r < rows.length; r++) {
          const vals = rows[r];
          const get = (...names) => {
            const i = findCol(...names);
            return i >= 0 ? (vals[i] || "").trim() : "";
          };
          const title = get("book name", "title", "book title");
          const author = get("author", "author(s)", "authors");
          if (!title || !author) continue;

          let accessionNo = get("book number", "booknumber", "accessionno", "accession no.", "accession", "id");
          if (!accessionNo || usedAcc.has(accessionNo.toLowerCase())) {
            accessionNo = nextCode([...state.books, ...toAdd], "accessionNo", "LIB", 4);
          }
          usedAcc.add(accessionNo.toLowerCase());

          const hasBookSection = findCol("book section", "booksection", "subject") !== -1;
          const letterCategory = hasBookSection
            ? get("category", "letter category", "category (a-y)")
            : get("letter category", "category (a-y)");

          const rawCover = get("cover url", "coverurl", "cover_url", "cover");
          toAdd.push({
            id: uid("bk"),
            accessionNo,
            title,
            author,
            publisher: get("publisher"),
            coverUrl: isSafeImageUrl(rawCover) ? rawCover : "",
            category: get("book section", "booksection", "subject") || (!hasBookSection ? get("category") : "") || "General",
            letterCategory: LETTER_CATEGORIES.includes(letterCategory.toUpperCase()) ? letterCategory.toUpperCase() : "",
            copies: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        }

        await pushCollectionsToSupabase(toAdd, [], []);
        await pullFromSupabase({ silent: true });
        resetBookForm();
        showToast(`Imported ${toAdd.length} books to Supabase.`);
      } catch (err) {
        alert(`Import failed: ${err.message}`);
      } finally {
        e.target.value = "";
      }
    };
    reader.readAsText(file);
  }

  // ---------- Sample Data ----------
  async function loadSampleData() {
    if (
      (state.books.length > 0 || state.members.length > 0) &&
      !confirm("Append sample books to your Supabase catalog?")
    ) {
      return;
    }

    const newBooks = [];
    const sampleSpecs = [
      {
        title: "Introduction to Algorithms",
        author: "Thomas H. Cormen, Charles E. Leiserson",
        publisher: "MIT Press",
        category: "Computer Science",
        letterCategory: "C",
      },
      {
        title: "The Brothers Karamazov",
        author: "Fyodor Dostoevsky",
        publisher: "Penguin Classics",
        category: "Literature & Fiction",
        letterCategory: "L",
      },
      {
        title: "Linear Algebra Done Right",
        author: "Sheldon Axler",
        publisher: "Springer",
        category: "Mathematics",
        letterCategory: "M",
      },
    ];

    for (const spec of sampleSpecs) {
      newBooks.push({
        id: uid("bk"),
        accessionNo: nextCode([...state.books, ...newBooks], "accessionNo", "LIB", 4),
        title: spec.title,
        author: spec.author,
        publisher: spec.publisher,
        category: spec.category,
        letterCategory: spec.letterCategory,
        copies: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }

    const newMembers = [];
    if (state.members.length === 0) {
      for (const rawName of DARS_DEFAULT_MEMBERS) {
        newMembers.push({
          id: uid("mem"),
          memberCode: nextCode(newMembers, "memberCode", "MEM", 3),
          type: "Student",
          name: rawName.trim(),
          phone: "",
          email: "",
          department: "Madinul Uloom Dars",
          createdAt: new Date().toISOString(),
        });
      }
    }

    try {
      await pushCollectionsToSupabase(newBooks, newMembers, []);
      await pullFromSupabase({ silent: true });
      resetBookForm();
      resetMemberForm();
      showToast("Sample records saved to Supabase.");
    } catch (err) {
      showToast(`Failed to load sample records: ${err.message}`);
    }
  }

  // ---------- Barcode Scanner & ISBN Lookup ----------
  const scannerState = {
    mode: "isbn",
    stream: null,
    detector: null,
    rafId: null,
    active: false,
    lastCode: "",
    lastTime: 0,
  };

  function playScanBeep() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 1046.5;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.11);
      setTimeout(() => ctx.close(), 200);
    } catch (_) {
      // Ignore audio errors when blocked
    }
  }

  function setScannerStatus(text, tone = "neutral") {
    const el = $("scanner-status");
    el.textContent = text;
    el.className = `pill pill-${tone}`;
  }

  function stopScannerStream() {
    scannerState.active = false;
    if (scannerState.rafId) {
      cancelAnimationFrame(scannerState.rafId);
      scannerState.rafId = null;
    }
    if (scannerState.stream) {
      scannerState.stream.getTracks().forEach((t) => t.stop());
      scannerState.stream = null;
    }
    const video = $("scanner-video");
    if (video) video.srcObject = null;
  }

  function closeScanner() {
    stopScannerStream();
    const modal = $("scanner-modal");
    if (modal.open) modal.close();
  }

  function showScannerFallback(msg) {
    $("scanner-viewport").hidden = true;
    $("scanner-fallback").hidden = false;
    $("scanner-fallback-msg").textContent = msg;
    setScannerStatus("USB / Manual Ready", "amber");
  }

  async function populateCameraList() {
    const select = $("scanner-camera-select");
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      select.hidden = true;
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === "videoinput");
      if (cams.length <= 1) {
        select.hidden = true;
        return;
      }
      select.innerHTML = cams
        .map((c, idx) => `<option value="${escapeHtml(c.deviceId)}">${escapeHtml(c.label || `Camera ${idx + 1}`)}</option>`)
        .join("");
      select.hidden = false;
    } catch (_) {
      select.hidden = true;
    }
  }

  async function startCameraScanner(deviceId = "") {
    stopScannerStream();
    $("scanner-viewport").hidden = false;
    $("scanner-fallback").hidden = true;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showScannerFallback(
        "Camera access is unavailable in this browser context. You can still scan directly using a USB barcode scanner or enter the code below."
      );
      return;
    }

    if (!("BarcodeDetector" in window)) {
      showScannerFallback(
        "Live camera decoding (BarcodeDetector) is not supported in this browser. Plug in a USB barcode scanner or type the code below and press Enter."
      );
      return;
    }

    try {
      setScannerStatus("Starting camera...", "neutral");
      const constraints = {
        video: deviceId
          ? { deviceId: { exact: deviceId } }
          : { facingMode: { ideal: "environment" } },
        audio: false,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      scannerState.stream = stream;
      const video = $("scanner-video");
      video.srcObject = stream;
      await video.play();
      await populateCameraList();

      const supported = typeof window.BarcodeDetector.getSupportedFormats === "function"
        ? await window.BarcodeDetector.getSupportedFormats()
        : ["ean_13", "ean_8", "upc_a", "code_128", "code_39", "qr_code"];
      const preferred = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "codabar", "itf", "qr_code"];
      const formats = preferred.filter((f) => supported.includes(f));
      scannerState.detector = new window.BarcodeDetector({
        formats: formats.length ? formats : undefined,
      });

      scannerState.active = true;
      setScannerStatus("Scanning live...", "green");

      let lastDetect = 0;
      const tick = async (ts) => {
        if (!scannerState.active) return;
        if (ts - lastDetect >= 140 && video.readyState >= 2) {
          lastDetect = ts;
          try {
            const barcodes = await scannerState.detector.detect(video);
            if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
              const code = barcodes[0].rawValue.trim();
              if (code && (code !== scannerState.lastCode || Date.now() - scannerState.lastTime > 1500)) {
                scannerState.lastCode = code;
                scannerState.lastTime = Date.now();
                playScanBeep();
                closeScanner();
                handleScannedBarcode(code, scannerState.mode);
                return;
              }
            }
          } catch (_) {
            // Continue frame loop
          }
        }
        scannerState.rafId = requestAnimationFrame(tick);
      };
      scannerState.rafId = requestAnimationFrame(tick);
    } catch (err) {
      showScannerFallback(
        `Could not start camera (${err.name || "Error"}). Use a USB barcode scanner or enter the code below.`
      );
    }
  }

  function openScanner(mode = "bookNumber") {
    scannerState.mode = mode;
    const titles = {
      bookNumber: ["Scan Book Number", "Scan book barcode for Madinul Uloom Dars catalog"],
      catalog: ["Scan Catalog Barcode", "Scan Book Number barcode to search catalog"],
      checkup: ["Scan for Availability Checkup", "Scan Book Number barcode to check status & mark verified"],
      loan: ["Scan Book or Member", "Scan Book Number or Member ID for circulation"],
    };
    const [t, sub] = titles[mode] || titles.bookNumber;
    $("scanner-modal-title").textContent = t;
    $("scanner-modal-subtitle").textContent = sub;
    $("scanner-manual-input").value = "";
    $("scanner-modal").showModal();
    setTimeout(() => $("scanner-manual-input").focus(), 60);
    startCameraScanner();
  }

  function findBookByBarcode(code) {
    const clean = code.trim().toLowerCase();
    const cleanIsbn = normalizeIsbn(code);
    return state.books.find(
      (b) =>
        b.accessionNo.toLowerCase() === clean ||
        (cleanIsbn && b.isbn && normalizeIsbn(b.isbn) === cleanIsbn)
    );
  }

  async function handleScannedBarcode(rawCode, mode) {
    const code = String(rawCode || "").trim();
    if (!code) return;

    if (mode === "bookNumber") {
      document.querySelector('.nav-tab[data-tab="entry"]').click();
      $("book-accession").value = code;
      const existing = findBookByBarcode(code);
      if (existing) {
        showToast(`Book Number already exists: "${existing.title}" (${existing.accessionNo})`);
      } else {
        showToast(`Scanned Book Number: ${code}`);
      }
      $("book-title").focus();
      return;
    }

    if (mode === "catalog") {
      document.querySelector('.nav-tab[data-tab="catalog"]').click();
      $("catalog-search").value = code;
      renderCatalog();
      showToast(`Filtered catalog for "${code}"`);
      return;
    }

    if (mode === "checkup") {
      $("checkup-search").value = code;
      const book = findBookByBarcode(code);
      if (book) {
        if (!state.verifiedBookIds.includes(book.id)) {
          await toggleBookVerified(book.id, true);
        }
        const avail = getAvailableCopies(book);
        showToast(
          avail > 0
            ? `${book.accessionNo} — "${book.title}": Available & Verified`
            : `${book.accessionNo} — "${book.title}": Issued Out (Verified)`
        );
      } else {
        showToast(`No book found matching "${code}"`);
      }
      renderCheckup();
      return;
    }

    if (mode === "loan") {
      processLoanScan(code);
    }
  }

  function processLoanScan(rawCode) {
    const code = String(rawCode || "").trim();
    if (!code) return;
    const errBox = $("loan-form-error");

    const member = state.members.find(
      (m) => m.memberCode.toLowerCase() === code.toLowerCase()
    );
    if (member) {
      $("loan-member").value = member.id;
      showError(errBox, "");
      showToast(`Selected member: ${member.name} (${member.memberCode})`);
      return;
    }

    const book = findBookByBarcode(code);
    if (!book) {
      showError(errBox, `No book or member found matching barcode "${code}".`);
      return;
    }

    const avail = getAvailableCopies(book);
    if (avail > 0) {
      $("loan-book").value = book.id;
      showError(errBox, "");
      showToast(`Selected book: ${book.title} (${book.accessionNo})`);
      return;
    }

    // No copies available — check if there is an active loan for quick return
    const activeLoan = state.loans.find((l) => l.bookId === book.id && !l.returnedAt);
    if (activeLoan) {
      const borrower = state.members.find((m) => m.id === activeLoan.memberId);
      if (
        confirm(
          `"${book.title}" (${book.accessionNo}) is currently issued to ${
            borrower?.name || "a member"
          }. Mark it as returned now?`
        )
      ) {
        returnLoan(activeLoan.id);
      }
    } else {
      showError(errBox, `"${book.title}" has 0 copies available.`);
    }
  }

  // ---------- Books Available Checkup ----------
  function renderCheckupSectionOptions() {
    const select = $("checkup-section-filter");
    const current = select.value;
    const sections = Array.from(
      new Set(state.books.map((b) => b.category).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));

    select.innerHTML = `<option value="">All Sections</option>` +
      sections.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    if (sections.includes(current)) {
      select.value = current;
    }
    return sections;
  }

  function renderCheckup() {
    const sections = renderCheckupSectionOptions();
    const activeSection = $("checkup-section-filter").value;
    const activeLetter = $("checkup-letter-filter").value;
    const statusFilter = $("checkup-status-filter").value;
    const q = $("checkup-search").value.trim().toLowerCase();
    const verifiedSet = new Set(state.verifiedBookIds);

    // Build section chips
    const totalTitles = state.books.length;
    const totalAvailTitles = state.books.filter((b) => getAvailableCopies(b) > 0).length;
    const chips = [
      {
        value: "",
        label: "All Sections",
        avail: totalAvailTitles,
        total: totalTitles,
      },
      ...sections.map((sec) => {
        const inSec = state.books.filter((b) => b.category === sec);
        const availInSec = inSec.filter((b) => getAvailableCopies(b) > 0).length;
        return {
          value: sec,
          label: sec,
          avail: availInSec,
          total: inSec.length,
        };
      }),
    ];

    $("checkup-sections-bar").innerHTML = chips
      .map(
        (c) => `
          <button type="button" class="section-chip ${activeSection === c.value ? "active" : ""}" data-checkup-section="${escapeHtml(c.value)}">
            <span class="section-chip-name">${escapeHtml(c.label)}</span>
            <span class="section-chip-count">${c.avail}/${c.total} avail</span>
          </button>
        `
      )
      .join("");

    // Progress badge
    const verifiedCount = state.books.filter((b) => verifiedSet.has(b.id)).length;
    const progressEl = $("checkup-progress-badge");
    progressEl.textContent = `Verified: ${verifiedCount} / ${totalTitles}`;
    progressEl.className = `pill ${totalTitles > 0 && verifiedCount === totalTitles ? "pill-green" : "pill-neutral"}`;

    // Filter rows
    const rows = state.books.filter((b) => {
      if (activeSection && b.category !== activeSection) return false;
      if (activeLetter && b.letterCategory !== activeLetter) return false;
      const avail = getAvailableCopies(b);
      if (statusFilter === "available" && avail <= 0) return false;
      if (statusFilter === "issued" && avail > 0) return false;
      if (statusFilter === "unverified" && verifiedSet.has(b.id)) return false;

      if (!q) return true;
      return [b.accessionNo, b.title, b.author, b.publisher, b.category, b.letterCategory]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });

    $("checkup-filter-summary").textContent =
      rows.length === totalTitles
        ? `Showing all ${totalTitles} book${totalTitles === 1 ? "" : "s"}`
        : `Showing ${rows.length} of ${totalTitles} books`;

    const tbody = $("checkup-tbody");
    const empty = $("checkup-empty");

    if (rows.length === 0) {
      tbody.innerHTML = "";
      empty.hidden = false;
      return;
    }

    empty.hidden = true;
    tbody.innerHTML = rows
      .map((book) => {
        const avail = getAvailableCopies(book);
        const total = Math.max(1, Number(book.copies) || 1);
        const isVerified = verifiedSet.has(book.id);
        const activeLoans = state.loans.filter((l) => l.bookId === book.id && !l.returnedAt);

        let availHtml = "";
        let actionHtml = "";

        if (avail > 0) {
          const availLabel = total === 1 ? "Available on Shelf" : `${avail}/${total} Available`;
          availHtml = `<span class="pill pill-green">${availLabel}</span>`;
          if (activeLoans.length > 0) {
            const names = activeLoans
              .map((l) => state.members.find((m) => m.id === l.memberId)?.name || "Member")
              .join(", ");
            availHtml += `<div class="cell-sub">Also issued to: ${escapeHtml(names)}</div>`;
          }
          actionHtml = `<button type="button" class="action-btn primary" data-checkup-issue="${escapeHtml(book.id)}">Issue</button>`;
        } else {
          const loan = activeLoans[0];
          const borrower = loan ? state.members.find((m) => m.id === loan.memberId) : null;
          const overdue = loan ? isLoanOverdue(loan) : false;
          availHtml = `<span class="pill ${overdue ? "pill-red" : "pill-amber"}">${overdue ? "Overdue" : "Issued Out"}</span>`;
          if (loan) {
            availHtml += `<div class="cell-sub">With: ${escapeHtml(borrower?.name || "Member")} (Due ${escapeHtml(loan.dueDate)})</div>`;
            actionHtml = `<button type="button" class="action-btn" data-checkup-return="${escapeHtml(loan.id)}">Return</button>`;
          }
        }

        return `
          <tr class="${isVerified ? "checkup-verified-row" : ""}">
            <td>
              <label class="checkup-toggle">
                <input type="checkbox" data-checkup-verify="${escapeHtml(book.id)}" ${isVerified ? "checked" : ""} />
                <span>${isVerified ? "Checked" : "Verify"}</span>
              </label>
            </td>
            <td><span class="mono">${escapeHtml(book.accessionNo)}</span></td>
            <td>
              <div class="table-book-cell">
                ${isSafeImageUrl(book.coverUrl) ? `<img class="table-cover-thumb" src="${escapeHtml(book.coverUrl)}" alt="" loading="lazy" data-checkup-view="${escapeHtml(book.id)}" />` : ""}
                <div class="cell-title" data-checkup-view="${escapeHtml(book.id)}">${escapeHtml(book.title)}</div>
              </div>
            </td>
            <td>${escapeHtml(book.author || "—")}</td>
            <td>${escapeHtml(book.publisher || "—")}</td>
            <td>${book.letterCategory ? `<span class="pill pill-neutral mono">${escapeHtml(book.letterCategory)}</span>` : `<span class="cell-sub">—</span>`}</td>
            <td><span class="pill pill-neutral">${escapeHtml(book.category)}</span></td>
            <td>${availHtml}</td>
            <td class="actions-col">${actionHtml}</td>
          </tr>
        `;
      })
      .join("");
  }

  async function toggleBookVerified(bookId, checked) {
    try {
      await sbRequest(`library_books?id=eq.${encodeURIComponent(bookId)}`, {
        method: "PATCH",
        body: { verified: Boolean(checked), updated_at: new Date().toISOString() },
      });
      const set = new Set(state.verifiedBookIds);
      if (checked) set.add(bookId);
      else set.delete(bookId);
      state.verifiedBookIds = Array.from(set);
      saveState();
      renderCheckup();
      renderAnalytics();
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      showToast(`Checkup update failed: ${err.message}`);
      renderCheckup();
    }
  }

  // ---------- Supabase Cloud Integration ----------
  const SUPABASE_SCHEMA_SQL = `-- Madinul Uloom Dars — Library Organizer Supabase Schema
create table if not exists public.library_books (
  id text primary key,
  accession_no text not null unique,
  title text not null,
  category text not null default 'General',
  letter_category text not null default '',
  author text not null,
  publisher text not null default '',
  cover_url text not null default '',
  copies integer not null default 1,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.library_books
  add column if not exists cover_url text not null default '';

create table if not exists public.library_members (
  id text primary key,
  member_code text not null unique,
  type text not null default 'Student',
  name text not null,
  phone text not null default '',
  email text not null default '',
  department text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.library_loans (
  id text primary key,
  book_id text not null references public.library_books(id) on delete cascade,
  member_id text not null references public.library_members(id) on delete cascade,
  issue_date text not null,
  due_date text not null,
  remarks text not null default '',
  returned_at text,
  created_at timestamptz not null default now()
);

create index if not exists library_loans_book_id_idx on public.library_loans (book_id);
create index if not exists library_loans_member_id_idx on public.library_loans (member_id);

alter table public.library_books enable row level security;
alter table public.library_members enable row level security;
alter table public.library_loans enable row level security;

grant select, insert, update, delete on public.library_books to anon, authenticated;
grant select, insert, update, delete on public.library_members to anon, authenticated;
grant select, insert, update, delete on public.library_loans to anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'library_books' and policyname = 'Allow anon access to library_books') then
    create policy "Allow anon access to library_books" on public.library_books for all to anon, authenticated using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'library_members' and policyname = 'Allow anon access to library_members') then
    create policy "Allow anon access to library_members" on public.library_members for all to anon, authenticated using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'library_loans' and policyname = 'Allow anon access to library_loans') then
    create policy "Allow anon access to library_loans" on public.library_loans for all to anon, authenticated using (true) with check (true);
  end if;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('book-covers', 'book-covers', true, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public read book covers" on storage.objects;
create policy "Public read book covers" on storage.objects for select to anon, authenticated using (bucket_id = 'book-covers');
drop policy if exists "Allow upload book covers" on storage.objects;
create policy "Allow upload book covers" on storage.objects for insert to anon, authenticated with check (bucket_id = 'book-covers');
drop policy if exists "Allow update book covers" on storage.objects;
create policy "Allow update book covers" on storage.objects for update to anon, authenticated using (bucket_id = 'book-covers') with check (bucket_id = 'book-covers');
drop policy if exists "Allow delete book covers" on storage.objects;
create policy "Allow delete book covers" on storage.objects for delete to anon, authenticated using (bucket_id = 'book-covers');`;

  const DEFAULT_SUPABASE_CONFIG = {
    url: "https://clzrukxpxktxjvsnjtzr.supabase.co",
    key: "sb_publishable_zUmi3chNEk4Zo_OFsoxteg_dq64uQX0",
    connected: true,
  };

  function isSupabaseConnected() {
    return Boolean(state.supabase.connected && state.supabase.url && state.supabase.key);
  }

  function loadSupabaseConfig() {
    try {
      const raw = localStorage.getItem(SUPABASE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const url = String(parsed.url || "").trim().replace(/\/+$/, "");
        const key = String(parsed.key || "").trim();
        state.supabase = url && key
          ? { url, key, connected: true }
          : { ...DEFAULT_SUPABASE_CONFIG };
      } else {
        state.supabase = { ...DEFAULT_SUPABASE_CONFIG };
      }
    } catch (_) {
      state.supabase = { ...DEFAULT_SUPABASE_CONFIG };
    }
    updateCloudStatusUi("syncing", "Connecting...");
  }

  function saveSupabaseConfig() {
    localStorage.setItem(SUPABASE_STORAGE_KEY, JSON.stringify(state.supabase));
  }

  function updateCloudStatusUi(mode, label) {
    const pill = $("btn-cloud-status");
    const text = $("cloud-status-text");
    const modalStatus = $("sb-modal-status");

    if (pill) {
      pill.classList.remove("connected", "syncing", "error");
      if (mode === "connected" || mode === "syncing" || mode === "error") {
        pill.classList.add(mode);
      }
    }
    if (text) text.textContent = label;

    if (modalStatus) {
      modalStatus.textContent = label;
      modalStatus.className = `pill ${
        mode === "connected"
          ? "pill-green"
          : mode === "error"
            ? "pill-red"
            : mode === "syncing"
              ? "pill-amber"
              : "pill-neutral"
      }`;
    }
  }

  function bookToRow(b) {
    const row = {
      id: b.id,
      accession_no: b.accessionNo,
      title: b.title,
      category: b.category || "General",
      letter_category: b.letterCategory || "",
      author: b.author,
      publisher: b.publisher || "",
      copies: Math.max(1, Number(b.copies) || 1),
      verified: state.verifiedBookIds.includes(b.id),
      created_at: b.createdAt || new Date().toISOString(),
      updated_at: b.updatedAt || new Date().toISOString(),
    };
    if (state.supabase.hasCoverColumn || b.coverUrl) {
      row.cover_url = b.coverUrl || "";
    }
    return row;
  }

  function rowToBook(r) {
    return {
      id: r.id,
      accessionNo: r.accession_no,
      title: r.title,
      category: r.category || "General",
      letterCategory: r.letter_category || "",
      author: r.author,
      publisher: r.publisher || "",
      coverUrl: r.cover_url || "",
      copies: Math.max(1, Number(r.copies) || 1),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  function memberToRow(m) {
    return {
      id: m.id,
      member_code: m.memberCode,
      type: m.type || "Student",
      name: m.name,
      phone: m.phone || "",
      email: m.email || "",
      department: m.department || "",
      created_at: m.createdAt || new Date().toISOString(),
    };
  }

  function rowToMember(r) {
    return {
      id: r.id,
      memberCode: r.member_code,
      type: r.type || "Student",
      name: r.name,
      phone: r.phone || "",
      email: r.email || "",
      department: r.department || "",
      createdAt: r.created_at,
    };
  }

  function loanToRow(l) {
    return {
      id: l.id,
      book_id: l.bookId,
      member_id: l.memberId,
      issue_date: l.issueDate,
      due_date: l.dueDate,
      remarks: l.remarks || "",
      returned_at: l.returnedAt || null,
      created_at: l.createdAt || new Date().toISOString(),
    };
  }

  function rowToLoan(r) {
    return {
      id: r.id,
      bookId: r.book_id,
      memberId: r.member_id,
      issueDate: r.issue_date,
      dueDate: r.due_date,
      remarks: r.remarks || "",
      returnedAt: r.returned_at || null,
      createdAt: r.created_at,
    };
  }

  function buildSupabaseHeaders(extra = {}) {
    const { key } = state.supabase;
    const headers = { apikey: key, ...extra };
    if (!key.startsWith("sb_")) {
      headers.Authorization = `Bearer ${key}`;
    }
    return headers;
  }

  async function sbRequest(path, { method = "GET", body = null, prefer = "" } = {}) {
    const { url, key } = state.supabase;
    if (!url || !key) throw new Error("Supabase URL and Key are required.");
    const headers = buildSupabaseHeaders({ "Content-Type": "application/json" });
    if (prefer) headers.Prefer = prefer;

    const res = await fetch(`${url}/rest/v1/${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const err = await res.json();
        detail = err.message || err.error || err.hint || detail;
      } catch (_) {}
      throw new Error(detail);
    }

    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  const PIN_SALT = "mudars-pin-2026";
  const PIN_HASH = "e0b404efe1a62a50c49bee4f03c482fea4995b045434521051fd8fe4573b02cb";

  async function sha256Hex(message) {
    const bytes = new TextEncoder().encode(message);
    if (window.crypto && window.crypto.subtle) {
      const digest = await window.crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }
    // Pure-JS SHA-256 fallback when crypto.subtle is unavailable (e.g. non-HTTPS LAN)
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const len = bytes.length;
    const bitLen = len * 8;
    const padLen = ((len + 9 + 63) & ~63);
    const padded = new Uint8Array(padLen);
    padded.set(bytes);
    padded[len] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padLen - 4, bitLen >>> 0, false);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    const w = new Uint32Array(64);
    for (let i = 0; i < padLen; i += 64) {
      for (let t = 0; t < 16; t++) w[t] = view.getUint32(i + t * 4, false);
      for (let t = 16; t < 64; t++) {
        const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let t = 0; t < 64; t++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map((x) => x.toString(16).padStart(8, "0")).join("");
  }

  async function verifyPinCode(pin) {
    const cleanPin = String(pin || "").trim();
    const digest = await sha256Hex(`${PIN_SALT}:${cleanPin}`);
    return digest === PIN_HASH;
  }

  function savePinSession() {
    state.unlocked = true;
    try {
      localStorage.removeItem(LEGACY_AUTH_SESSION_KEY);
      localStorage.setItem(PIN_SESSION_KEY, JSON.stringify({ unlocked: true, expiresAt: Date.now() + 12 * 3600 * 1000 }));
    } catch (_) {}
  }

  function hasValidPinSession() {
    try {
      localStorage.removeItem(LEGACY_AUTH_SESSION_KEY);
      const raw = localStorage.getItem(PIN_SESSION_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (parsed?.unlocked && parsed?.expiresAt && Date.now() < parsed.expiresAt) {
        return true;
      }
      localStorage.removeItem(PIN_SESSION_KEY);
      return false;
    } catch (_) {
      return false;
    }
  }

  function clearPinSession() {
    state.unlocked = false;
    try {
      localStorage.removeItem(PIN_SESSION_KEY);
    } catch (_) {}
  }

  function showLockScreen() {
    state.unlocked = false;
    const pinCard = document.querySelector(".pin-card");
    if (pinCard) pinCard.classList.remove("is-unlocking", "is-shaking");
    const launchScreen = $("launch-screen");
    if (launchScreen) {
      launchScreen.hidden = true;
      launchScreen.classList.remove("is-visible", "is-gate-open", "is-gate-ending");
    }
    setLaunchMeterProgress(0, 1);
    clearLaunchCleanupTimer();
    stopCelebrationParticles();
    stopBismillahSound();
    $("dashboard-shell").classList.remove("is-launching-in");
    $("auth-screen").hidden = false;
    $("dashboard-shell").hidden = true;
    $("btn-lock-app").hidden = true;
    showError($("pin-error"), "");
    if ($("pin-input")) {
      $("pin-input").value = "";
      $("pin-input").type = "password";
      $("pin-input").focus();
    }
    if ($("btn-pin-toggle")) $("btn-pin-toggle").textContent = "Show";
    state.books = [];
    state.members = [];
    state.loans = [];
    state.verifiedBookIds = [];
    state.selectedBookIds = [];
    renderAll();
  }

  function waitMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function triggerPinShake() {
    const pinCard = document.querySelector(".pin-card");
    if (!pinCard) return;
    pinCard.classList.remove("is-shaking");
    void pinCard.offsetWidth;
    pinCard.classList.add("is-shaking");
  }

  const BISMILLAH_AUDIO_SRC = "assets/bismillah.mp3";
  let requestedGateDurationMs = 15000;
  let launchCleanupTimer = null;
  let celebrationRafId = null;
  let launchAudio = null;

  function getLaunchAudio() {
    if (!launchAudio) {
      launchAudio = new Audio(BISMILLAH_AUDIO_SRC);
      launchAudio.preload = "auto";
      launchAudio.volume = 0.95;
    }
    return launchAudio;
  }

  function stopBismillahSound() {
    const soundBtn = $("btn-launch-sound");
    if (soundBtn) soundBtn.hidden = true;
    if (!launchAudio) return;
    try {
      launchAudio.pause();
      launchAudio.currentTime = 0;
    } catch (_) {}
  }

  function playBismillahSound() {
    const soundBtn = $("btn-launch-sound");
    if (soundBtn) soundBtn.hidden = true;
    try {
      const audio = getLaunchAudio();
      audio.pause();
      audio.currentTime = 0;
      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          if (soundBtn && !$("launch-screen").hidden) {
            soundBtn.hidden = false;
          }
        });
      }
    } catch (_) {
      if (soundBtn && !$("launch-screen").hidden) {
        soundBtn.hidden = false;
      }
    }
  }

  function clearLaunchCleanupTimer() {
    if (launchCleanupTimer) {
      clearTimeout(launchCleanupTimer);
      launchCleanupTimer = null;
    }
  }

  function stopCelebrationParticles() {
    if (celebrationRafId) {
      cancelAnimationFrame(celebrationRafId);
      celebrationRafId = null;
    }
    const canvas = $("celebration-canvas");
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.hidden = true;
    }
  }

  function startCelebrationParticles() {
    const canvas = $("celebration-canvas");
    if (!canvas) return;
    stopCelebrationParticles();

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const palette = [
      "#fde047",
      "#f59e0b",
      "#a855f7",
      "#38bdf8",
      "#22c55e",
      "#f43f5e",
      "#fb923c",
      "#ec4899",
      "#ffffff",
    ];

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resizeCanvas = () => {
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resizeCanvas();
    canvas.hidden = false;

    const width = () => window.innerWidth;
    const height = () => window.innerHeight;
    const particles = [];

    const spawnWave = (count, delayMs) => {
      const bornAt = performance.now() + delayMs;
      for (let i = 0; i < count; i++) {
        const shapeRoll = Math.random();
        particles.push({
          bornAt,
          x: Math.random() * width(),
          y: -16 - Math.random() * 160,
          vx: (Math.random() - 0.5) * 1.9,
          vy: 2.1 + Math.random() * 3.1,
          gravity: 0.042 + Math.random() * 0.03,
          w: shapeRoll > 0.72 ? 6 + Math.random() * 5 : 7 + Math.random() * 7,
          h: shapeRoll > 0.72 ? 6 + Math.random() * 5 : 11 + Math.random() * 9,
          type: shapeRoll > 0.78 ? "dot" : shapeRoll > 0.55 ? "ribbon" : "confetti",
          color: palette[Math.floor(Math.random() * palette.length)],
          angle: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 0.14,
          swayFreq: 0.02 + Math.random() * 0.03,
          swayAmp: 0.55 + Math.random() * 1.15,
          phase: Math.random() * Math.PI * 2,
          alpha: 0.92,
        });
      }
    };

    spawnWave(110, 0);
    spawnWave(75, 850);
    spawnWave(55, 1750);

    const startTime = performance.now();
    const maxRunMs = 7200;

    const tick = (now) => {
      if (now - startTime > maxRunMs || !state.unlocked) {
        stopCelebrationParticles();
        window.removeEventListener("resize", resizeCanvas);
        return;
      }

      ctx.clearRect(0, 0, width(), height());
      let activeCount = 0;

      for (const p of particles) {
        if (now < p.bornAt) {
          activeCount++;
          continue;
        }
        p.vy = Math.min(p.vy + p.gravity, 6.4);
        p.x += p.vx + Math.sin(p.phase + now * p.swayFreq * 0.12) * p.swayAmp;
        p.y += p.vy;
        p.angle += p.spin;

        if (p.y > height() + 36) continue;
        activeCount++;

        const fadeStart = height() * 0.82;
        const alpha = p.y > fadeStart ? Math.max(0, 1 - (p.y - fadeStart) / (height() * 0.2)) : p.alpha;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.fillStyle = p.color;

        if (p.type === "dot") {
          ctx.beginPath();
          ctx.arc(0, 0, p.w * 0.46, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.type === "ribbon") {
          const flutter = 0.45 + Math.abs(Math.cos(p.angle * 1.4)) * 0.55;
          ctx.fillRect(-p.w * 0.35, -p.h * 0.7, p.w * 0.7, p.h * 1.4 * flutter);
        } else {
          const scaleY = Math.cos(p.angle * 1.6);
          ctx.fillRect(-p.w / 2, (-p.h * scaleY) / 2, p.w, p.h * scaleY);
        }
        ctx.restore();
      }

      if (activeCount === 0) {
        stopCelebrationParticles();
        window.removeEventListener("resize", resizeCanvas);
        return;
      }

      celebrationRafId = requestAnimationFrame(tick);
    };

    window.addEventListener("resize", resizeCanvas);
    celebrationRafId = requestAnimationFrame(tick);
  }

  const LAUNCH_RING_CIRCUMFERENCE = 2 * Math.PI * 49;

  function setLaunchMeterProgress(percent, activeStep) {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    const ring = $("launch-ring-circle");
    const pctLabel = $("launch-percent");
    if (ring) {
      ring.style.strokeDashoffset = String((LAUNCH_RING_CIRCUMFERENCE * (100 - pct)) / 100);
    }
    if (pctLabel) {
      pctLabel.textContent = `${pct}%`;
    }
    document.querySelectorAll("[data-launch-step]").forEach((el) => {
      const stepNum = Number(el.getAttribute("data-launch-step"));
      el.classList.remove("is-active", "is-done");
      if (stepNum < activeStep || (pct === 100 && stepNum <= activeStep)) {
        el.classList.add("is-done");
      } else if (stepNum === activeStep) {
        el.classList.add("is-active");
      }
    });
  }

  async function enterDashboard({ animateLaunch = false, gateDurationMs = requestedGateDurationMs } = {}) {
    state.unlocked = true;
    $("btn-lock-app").hidden = false;

    if (!animateLaunch) {
      $("auth-screen").hidden = true;
      $("dashboard-shell").hidden = false;
      await pullFromSupabase({ silent: true });
      return;
    }

    const totalGateMs = Math.max(2000, Number(gateDurationMs) || 15000);
    requestedGateDurationMs = 15000;

    playBismillahSound();

    const pinCard = document.querySelector(".pin-card");
    const launchScreen = $("launch-screen");
    const statusLabel = $("launch-status");
    const dashboardShell = $("dashboard-shell");

    if (!$("auth-screen").hidden && pinCard) {
      pinCard.classList.add("is-unlocking");
      await waitMs(220);
      pinCard.classList.remove("is-unlocking");
    }

    $("auth-screen").hidden = true;

    if (launchScreen) {
      launchScreen.style.setProperty("--gate-open-duration", `${totalGateMs}ms`);
      launchScreen.classList.remove("is-gate-open", "is-gate-ending", "is-visible");
      launchScreen.hidden = false;
      setLaunchMeterProgress(22, 1);
      if (statusLabel) statusLabel.textContent = "PIN verified · Preparing grand opening...";
      requestAnimationFrame(() => launchScreen.classList.add("is-visible"));
    }

    const syncPromise = pullFromSupabase({ silent: true });

    await waitMs(420);
    setLaunchMeterProgress(64, 2);
    if (statusLabel) statusLabel.textContent = "Loading library catalog & shelves...";

    await Promise.all([syncPromise, waitMs(560)]);
    setLaunchMeterProgress(100, 3);
    if (statusLabel) statusLabel.textContent = "Opening Library Gates · Grand Inauguration";

    await waitMs(320);

    // Start the 15s Gold Gate opening + glowing inner portal light + card ending exit
    if (launchScreen) {
      launchScreen.classList.add("is-gate-open");
    }

    // Reveal dashboard behind the parting golden gates once center crack glows open
    const dropLeadDelay = Math.round(totalGateMs * 0.24);
    await waitMs(dropLeadDelay);

    clearLaunchCleanupTimer();
    dashboardShell.classList.remove("is-launching-in");
    dashboardShell.hidden = false;
    void dashboardShell.offsetWidth;
    dashboardShell.classList.add("is-launching-in");
    launchCleanupTimer = setTimeout(() => {
      dashboardShell.classList.remove("is-launching-in");
      launchCleanupTimer = null;
    }, 1500);

    if (launchScreen) {
      const endFadeMs = 820;
      const waitBeforeEnding = Math.max(400, totalGateMs - dropLeadDelay - endFadeMs);
      await waitMs(waitBeforeEnding);
      launchScreen.classList.add("is-gate-ending");
      await waitMs(endFadeMs);
      launchScreen.hidden = true;
      launchScreen.classList.remove("is-visible", "is-gate-open", "is-gate-ending");
      setLaunchMeterProgress(0, 1);
    }

    // Colorful celebration particles dropping top-to-bottom right after the gate ending animation
    startCelebrationParticles();
  }

  async function handlePinSubmit(e) {
    e.preventDefault();
    const errBox = $("pin-error");
    const pinInput = $("pin-input");
    const pin = pinInput.value.trim();

    showError(errBox, "");
    if (!pin) {
      showError(errBox, "Enter your 6-digit access PIN code.");
      triggerPinShake();
      pinInput.focus();
      return;
    }

    const submitBtn = $("btn-pin-submit");
    submitBtn.disabled = true;
    submitBtn.textContent = "Unlocking...";

    try {
      if (!(await verifyPinCode(pin))) {
        showError(errBox, "Incorrect PIN code. Please try again.");
        triggerPinShake();
        pinInput.select();
        pinInput.focus();
        return;
      }
      savePinSession();
      pinInput.value = "";
      await enterDashboard({ animateLaunch: true });
      showToast("Library Organizer unlocked.");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Unlock Library";
    }
  }

  function handleLockApp() {
    clearPinSession();
    showLockScreen();
    showToast("Library Organizer locked.");
  }

  function extractCoverObjectPath(coverUrl) {
    const cleanUrl = String(coverUrl || "").split("?")[0];
    const marker = `/storage/v1/object/public/${COVER_BUCKET}/`;
    const idx = cleanUrl.indexOf(marker);
    return idx >= 0 ? cleanUrl.slice(idx + marker.length) : "";
  }

  async function uploadBookCoverToStorage(bookId, file) {
    const { url, key } = state.supabase;
    if (!url || !key) throw new Error("Supabase URL and Key are required.");
    const blob = await resizeCoverImageFile(file);
    const mime = blob.type || "image/jpeg";
    const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "jpg";
    const objectName = `${bookId.replace(/[^a-zA-Z0-9_-]/g, "")}.${ext}`;

    const headers = buildSupabaseHeaders({
      "Content-Type": mime,
      "x-upsert": "true",
    });

    const res = await fetch(`${url}/storage/v1/object/${COVER_BUCKET}/${objectName}`, {
      method: "POST",
      headers,
      body: blob,
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const err = await res.json();
        detail = err.message || err.error || detail;
      } catch (_) {}
      throw new Error(`Cover upload failed (${detail}). Run Setup SQL in Supabase Cloud to enable the book-covers bucket.`);
    }

    return `${url}/storage/v1/object/public/${COVER_BUCKET}/${objectName}?t=${Date.now()}`;
  }

  async function deleteBookCoverFromStorage(coverUrl) {
    const objectPath = extractCoverObjectPath(coverUrl);
    if (!objectPath) return;
    const { url, key } = state.supabase;
    if (!url || !key) return;
    const headers = buildSupabaseHeaders();
    try {
      await fetch(`${url}/storage/v1/object/${COVER_BUCKET}/${objectPath}`, {
        method: "DELETE",
        headers,
      });
    } catch (_) {
      // Best-effort cleanup
    }
  }

  async function pullFromSupabase({ silent = false } = {}) {
    if (!state.supabase.url || !state.supabase.key) return false;
    updateCloudStatusUi("syncing", "Loading...");
    try {
      const [bookRows, memberRows, loanRows] = await Promise.all([
        sbRequest("library_books?select=*&order=created_at.desc"),
        sbRequest("library_members?select=*&order=created_at.desc"),
        sbRequest("library_loans?select=*&order=created_at.desc"),
      ]);

      state.supabase.hasCoverColumn =
        Array.isArray(bookRows) &&
        bookRows.length > 0 &&
        Object.prototype.hasOwnProperty.call(bookRows[0], "cover_url");
      state.books = Array.isArray(bookRows) ? bookRows.map(rowToBook) : [];
      state.verifiedBookIds = Array.isArray(bookRows)
        ? bookRows.filter((r) => r.verified).map((r) => r.id)
        : [];
      state.members = Array.isArray(memberRows) ? memberRows.map(rowToMember) : [];
      state.loans = Array.isArray(loanRows) ? loanRows.map(rowToLoan) : [];
      state.supabase.connected = true;

      saveState();
      renderAll();
      resetBookForm();
      resetMemberForm();
      updateCloudStatusUi("connected", "Online");
      if (!silent) {
        showToast(`Loaded ${state.books.length} books & ${state.members.length} members from Supabase.`);
      }
      return true;
    } catch (err) {
      updateCloudStatusUi("error", "Supabase Error");
      if (!silent) throw err;
      showToast(`Supabase load failed: ${err.message}`);
      return false;
    }
  }

  async function pushCollectionsToSupabase(books, members, loans) {
    updateCloudStatusUi("syncing", "Saving...");
    try {
      if (books.length > 0) {
        await sbRequest("library_books?on_conflict=id", {
          method: "POST",
          body: books.map(bookToRow),
          prefer: "resolution=merge-duplicates",
        });
      }
      if (members.length > 0) {
        await sbRequest("library_members?on_conflict=id", {
          method: "POST",
          body: members.map(memberToRow),
          prefer: "resolution=merge-duplicates",
        });
      }
      if (loans.length > 0) {
        await sbRequest("library_loans?on_conflict=id", {
          method: "POST",
          body: loans.map(loanToRow),
          prefer: "resolution=merge-duplicates",
        });
      }
      updateCloudStatusUi("connected", "Online");
    } catch (err) {
      updateCloudStatusUi("error", "Supabase Error");
      throw err;
    }
  }

  async function sbUpsertBook(book) {
    updateCloudStatusUi("syncing", "Saving...");
    try {
      await sbRequest("library_books?on_conflict=id", {
        method: "POST",
        body: [bookToRow(book)],
        prefer: "resolution=merge-duplicates",
      });
      updateCloudStatusUi("connected", "Online");
    } catch (err) {
      updateCloudStatusUi("error", "Supabase Error");
      throw err;
    }
  }

  async function sbUpsertMember(member) {
    updateCloudStatusUi("syncing", "Saving...");
    try {
      await sbRequest("library_members?on_conflict=id", {
        method: "POST",
        body: [memberToRow(member)],
        prefer: "resolution=merge-duplicates",
      });
      updateCloudStatusUi("connected", "Online");
    } catch (err) {
      updateCloudStatusUi("error", "Supabase Error");
      throw err;
    }
  }

  async function sbUpsertLoan(loan) {
    updateCloudStatusUi("syncing", "Saving...");
    try {
      await sbRequest("library_loans?on_conflict=id", {
        method: "POST",
        body: [loanToRow(loan)],
        prefer: "resolution=merge-duplicates",
      });
      updateCloudStatusUi("connected", "Online");
    } catch (err) {
      updateCloudStatusUi("error", "Supabase Error");
      throw err;
    }
  }

  async function sbDeleteRecord(table, id) {
    updateCloudStatusUi("syncing", "Deleting...");
    try {
      await sbRequest(`${table}?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      updateCloudStatusUi("connected", "Online");
    } catch (err) {
      updateCloudStatusUi("error", "Supabase Error");
      throw err;
    }
  }

  async function sbResetAllVerified() {
    updateCloudStatusUi("syncing", "Updating...");
    try {
      await sbRequest("library_books?verified=eq.true", {
        method: "PATCH",
        body: { verified: false, updated_at: new Date().toISOString() },
      });
      updateCloudStatusUi("connected", "Online");
    } catch (err) {
      updateCloudStatusUi("error", "Supabase Error");
      throw err;
    }
  }

  function openSupabaseModal() {
    $("sb-url").value = state.supabase.url || "";
    $("sb-key").value = state.supabase.key || "";
    $("sb-sql-preview").textContent = SUPABASE_SCHEMA_SQL;
    showError($("sb-form-error"), "");
    updateCloudStatusUi(
      isSupabaseConnected() ? "connected" : "error",
      isSupabaseConnected() ? "Connected (Supabase Only)" : "Not Connected"
    );
    $("supabase-modal").showModal();
  }

  // ---------- Analytics Tables ----------
  function computeSectionAnalytics() {
    const map = new Map();
    const verifiedSet = new Set(state.verifiedBookIds);

    for (const book of state.books) {
      const section = book.category || "General";
      if (!map.has(section)) {
        map.set(section, {
          section,
          titles: 0,
          copies: 0,
          available: 0,
          issued: 0,
          verified: 0,
          borrows: 0,
        });
      }
      const row = map.get(section);
      const total = Math.max(1, Number(book.copies) || 1);
      const avail = getAvailableCopies(book);
      const issued = Math.max(0, total - avail);
      const borrows = state.loans.filter((l) => l.bookId === book.id).length;

      row.titles += 1;
      row.copies += total;
      row.available += avail;
      row.issued += issued;
      if (verifiedSet.has(book.id)) row.verified += 1;
      row.borrows += borrows;
    }

    return Array.from(map.values()).sort((a, b) => b.titles - a.titles || a.section.localeCompare(b.section));
  }

  function renderAnalytics() {
    const totalTitles = state.books.length;
    const totalCopies = state.books.reduce((s, b) => s + Math.max(1, Number(b.copies) || 1), 0);
    const availableCopies = state.books.reduce((s, b) => s + getAvailableCopies(b), 0);
    const totalLoans = state.loans.length;
    const overdueCount = state.loans.filter((l) => isLoanOverdue(l)).length;
    const verifiedSet = new Set(state.verifiedBookIds);
    const verifiedCount = state.books.filter((b) => verifiedSet.has(b.id)).length;

    const availRate = totalCopies > 0 ? Math.round((availableCopies / totalCopies) * 100) : 0;
    const checkupRate = totalTitles > 0 ? Math.round((verifiedCount / totalTitles) * 100) : 0;

    $("an-avail-rate").textContent = `${availRate}%`;
    $("an-total-loans").textContent = totalLoans;
    $("an-overdue-loans").textContent = overdueCount;
    $("an-checkup-rate").textContent = `${checkupRate}%`;

    // 1. Section Analytics Table
    const sections = computeSectionAnalytics();
    const secTbody = $("analytics-sections-tbody");
    const secTfoot = $("analytics-sections-tfoot");
    const secEmpty = $("analytics-sections-empty");

    if (sections.length === 0) {
      secTbody.innerHTML = "";
      secTfoot.innerHTML = "";
      secEmpty.hidden = false;
    } else {
      secEmpty.hidden = true;
      const totals = { titles: 0, copies: 0, available: 0, issued: 0, verified: 0, borrows: 0 };

      secTbody.innerHTML = sections
        .map((r) => {
          totals.titles += r.titles;
          totals.copies += r.copies;
          totals.available += r.available;
          totals.issued += r.issued;
          totals.verified += r.verified;
          totals.borrows += r.borrows;
          const pct = r.copies > 0 ? Math.round((r.available / r.copies) * 100) : 0;
          const fillClass = pct >= 70 ? "high" : pct <= 30 ? "low" : "";

          return `
            <tr>
              <td><span class="pill pill-neutral">${escapeHtml(r.section)}</span></td>
              <td class="num">${r.titles}</td>
              <td class="num">${r.copies}</td>
              <td class="num">${r.available}</td>
              <td class="num">${r.issued}</td>
              <td>
                <div class="progress-cell">
                  <div class="progress-track"><div class="progress-fill ${fillClass}" style="width:${pct}%"></div></div>
                  <span class="mono">${pct}%</span>
                </div>
              </td>
              <td class="num">${r.verified}/${r.titles}</td>
              <td class="num">${r.borrows}</td>
            </tr>
          `;
        })
        .join("");

      const totalPct = totals.copies > 0 ? Math.round((totals.available / totals.copies) * 100) : 0;
      secTfoot.innerHTML = `
        <tr>
          <td>Total (${sections.length} section${sections.length === 1 ? "" : "s"})</td>
          <td class="num">${totals.titles}</td>
          <td class="num">${totals.copies}</td>
          <td class="num">${totals.available}</td>
          <td class="num">${totals.issued}</td>
          <td><span class="mono">${totalPct}% overall</span></td>
          <td class="num">${totals.verified}/${totals.titles}</td>
          <td class="num">${totals.borrows}</td>
        </tr>
      `;
    }

    // 2. Category (A-Y) Analytics Table
    const letterMap = new Map();
    for (const book of state.books) {
      const key = book.letterCategory || "Unassigned";
      if (!letterMap.has(key)) {
        letterMap.set(key, { key, titles: 0, copies: 0, available: 0, issued: 0 });
      }
      const item = letterMap.get(key);
      const total = Math.max(1, Number(book.copies) || 1);
      const avail = getAvailableCopies(book);
      item.titles += 1;
      item.copies += total;
      item.available += avail;
      item.issued += Math.max(0, total - avail);
    }

    const letterRows = Array.from(letterMap.values()).sort((a, b) => {
      if (a.key === "Unassigned") return 1;
      if (b.key === "Unassigned") return -1;
      return a.key.localeCompare(b.key);
    });

    const lettersTbody = $("analytics-letters-tbody");
    if (letterRows.length === 0) {
      lettersTbody.innerHTML = `<tr><td colspan="5" class="cell-sub">No books cataloged yet.</td></tr>`;
    } else {
      lettersTbody.innerHTML = letterRows
        .map((r) => {
          const pct = r.copies > 0 ? Math.round((r.available / r.copies) * 100) : 0;
          return `
            <tr>
              <td><span class="pill pill-neutral mono">${escapeHtml(r.key === "Unassigned" ? "Unassigned" : `Category ${r.key}`)}</span></td>
              <td class="num">${r.titles}</td>
              <td class="num">${r.available}</td>
              <td class="num">${r.issued}</td>
              <td>
                <div class="progress-cell">
                  <div class="progress-track"><div class="progress-fill ${pct >= 70 ? "high" : pct <= 30 ? "low" : ""}" style="width:${pct}%"></div></div>
                  <span class="mono">${pct}%</span>
                </div>
              </td>
            </tr>
          `;
        })
        .join("");
    }

    // 3. Member Borrowing Analytics Table
    const memberFilter = $("analytics-member-filter").value;
    const memberStats = state.members
      .map((m) => {
        const loans = state.loans.filter((l) => l.memberId === m.id);
        const active = loans.filter((l) => !l.returnedAt).length;
        const returned = loans.filter((l) => l.returnedAt).length;
        const overdue = loans.filter((l) => isLoanOverdue(l)).length;
        return {
          member: m,
          active,
          returned,
          total: loans.length,
          overdue,
        };
      })
      .filter((r) => (memberFilter === "active_or_past" ? r.total > 0 : true))
      .sort((a, b) => b.total - a.total || b.active - a.active || a.member.memberCode.localeCompare(b.member.memberCode));

    const memTbody = $("analytics-members-tbody");
    if (memberStats.length === 0) {
      memTbody.innerHTML = `<tr><td colspan="5" class="cell-sub">No matching member activity yet.</td></tr>`;
    } else {
      memTbody.innerHTML = memberStats
        .map(
          (r) => `
          <tr>
            <td>
              <strong>${escapeHtml(r.member.name)}</strong>
              <div class="cell-sub mono">${escapeHtml(r.member.memberCode)}</div>
            </td>
            <td class="num">${r.active}</td>
            <td class="num">${r.returned}</td>
            <td class="num"><strong>${r.total}</strong></td>
            <td class="num">${
              r.overdue > 0
                ? `<span class="pill pill-red">${r.overdue}</span>`
                : `<span class="cell-sub">0</span>`
            }</td>
          </tr>
        `
        )
        .join("");
    }
  }

  function exportAnalyticsCSV() {
    const sections = computeSectionAnalytics();
    if (sections.length === 0) {
      showToast("No analytics data to export yet.");
      return;
    }
    const headers = ["Book Section", "Titles", "Copies", "Available", "Issued", "Availability %", "Checkup Verified", "Total Borrows"];
    const lines = sections.map((r) => {
      const pct = r.copies > 0 ? Math.round((r.available / r.copies) * 100) : 0;
      return [
        csvEscape(r.section),
        r.titles,
        r.copies,
        r.available,
        r.issued,
        `${pct}%`,
        `${r.verified}/${r.titles}`,
        r.borrows,
      ].join(",");
    });
    downloadFile(
      `madinul-uloom-dars-analytics-${todayISO(0)}.csv`,
      [headers.join(","), ...lines].join("\r\n"),
      "text/csv;charset=utf-8"
    );
    showToast("Exported analytics table to CSV.");
  }

  // ---------- Render All ----------
  function renderAll() {
    renderStats();
    renderCatalog();
    renderCheckup();
    renderMembers();
    populateLoanSelects();
    renderLoans();
    renderAnalytics();
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    // PIN Lock Screen
    $("pin-form").addEventListener("submit", handlePinSubmit);
    $("pin-input").addEventListener("input", () => {
      showError($("pin-error"), "");
    });
    $("btn-pin-toggle").addEventListener("click", () => {
      const pin = $("pin-input");
      const show = pin.type === "password";
      pin.type = show ? "text" : "password";
      $("btn-pin-toggle").textContent = show ? "Hide" : "Show";
    });
    $("btn-lock-app").addEventListener("click", handleLockApp);
    if ($("btn-launch-sound")) {
      $("btn-launch-sound").addEventListener("click", () => {
        playBismillahSound();
      });
    }

    setupTabs();

    $("book-form").addEventListener("submit", handleBookSubmit);
    $("book-form").addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        $("book-form").requestSubmit();
      }
    });

    $("btn-reset-book-form").addEventListener("click", () => resetBookForm());
    $("btn-cancel-edit").addEventListener("click", () => resetBookForm());
    $("btn-gen-accession").addEventListener("click", () => {
      $("book-accession").value = nextCode(state.books, "accessionNo", "LIB", 4);
    });
    $("book-letter-category").addEventListener("change", () => {
      const code = $("book-letter-category").value;
      if (code && SECTION_NAME_BY_CODE[code]) {
        $("book-category").value = SECTION_NAME_BY_CODE[code];
      }
    });
    $("book-category").addEventListener("input", () => {
      const typed = $("book-category").value.trim().toLowerCase();
      if (SECTION_CODE_BY_NAME[typed]) {
        $("book-letter-category").value = SECTION_CODE_BY_NAME[typed];
      }
    });

    $("btn-choose-cover").addEventListener("click", () => {
      $("book-cover-file").click();
    });
    $("book-cover-file").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (!file.type.startsWith("image/")) {
        showToast("Please select an image file (JPG, PNG, or WebP).");
        e.target.value = "";
        return;
      }
      clearPendingCoverFile();
      state.pendingCoverFile = file;
      state.pendingCoverPreviewUrl = URL.createObjectURL(file);
      $("book-cover-url").value = "";
      setCoverPreview(state.pendingCoverPreviewUrl);
    });
    $("book-cover-url").addEventListener("input", () => {
      const urlVal = $("book-cover-url").value.trim();
      if (urlVal) {
        clearPendingCoverFile();
        setCoverPreview(urlVal);
      } else if (!state.pendingCoverFile) {
        setCoverPreview("");
      }
    });
    $("btn-remove-cover").addEventListener("click", () => {
      clearPendingCoverFile();
      $("book-cover-url").value = "";
      setCoverPreview("");
    });

    $("catalog-search").addEventListener("input", () => {
      if (!$("tab-catalog").classList.contains("active")) {
        document.querySelector('.nav-tab[data-tab="catalog"]').click();
      }
      renderCatalog();
    });
    $("filter-category").addEventListener("change", renderCatalog);
    $("filter-letter-category").addEventListener("change", renderCatalog);
    $("filter-availability").addEventListener("change", renderCatalog);

    document.querySelectorAll("#catalog-table th.sortable").forEach((th) => {
      th.addEventListener("click", () => {
        const key = th.dataset.sort;
        if (state.sort.key === key) {
          state.sort.dir = state.sort.dir === "asc" ? "desc" : "asc";
        } else {
          state.sort.key = key;
          state.sort.dir = "asc";
        }
        renderCatalog();
      });
    });

    $("catalog-tbody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === "view") openBookModal(id);
      if (action === "edit") startEditBook(id);
      if (action === "delete") deleteBook(id);
    });

    $("catalog-tbody").addEventListener("change", (e) => {
      const cb = e.target.closest("[data-book-select-id]");
      if (!cb) return;
      const id = cb.dataset.bookSelectId;
      if (cb.checked) {
        if (!state.selectedBookIds.includes(id)) state.selectedBookIds.push(id);
      } else {
        state.selectedBookIds = state.selectedBookIds.filter((x) => x !== id);
      }
      updateCatalogSelectionUi();
    });

    $("catalog-select-all").addEventListener("change", (e) => {
      const visibleIds = getFilteredSortedBooks().map((b) => b.id);
      if (e.target.checked) {
        state.selectedBookIds = Array.from(new Set([...state.selectedBookIds, ...visibleIds]));
      } else {
        const visibleSet = new Set(visibleIds);
        state.selectedBookIds = state.selectedBookIds.filter((id) => !visibleSet.has(id));
      }
      renderCatalog();
    });

    $("btn-delete-selected-books").addEventListener("click", () => {
      deleteBooksByIds(state.selectedBookIds);
    });

    $("btn-delete-all-books").addEventListener("click", () => {
      deleteBooksByIds(state.books.map((b) => b.id), { deleteAll: true });
    });

    $("btn-delete-editing-book").addEventListener("click", () => {
      const id = $("book-edit-id").value.trim();
      if (id) deleteBook(id);
    });

    $("btn-close-modal").addEventListener("click", () => $("book-detail-modal").close());
    $("btn-modal-delete").addEventListener("click", () => {
      if (state.activeModalBookId) deleteBook(state.activeModalBookId);
    });
    $("btn-modal-print-label").addEventListener("click", () => {
      if (state.activeModalBookId) printBookBarcodeLabel(state.activeModalBookId);
    });
    $("btn-modal-edit").addEventListener("click", () => {
      const id = state.activeModalBookId;
      $("book-detail-modal").close();
      if (id) startEditBook(id);
    });
    $("btn-modal-duplicate").addEventListener("click", () => {
      const id = state.activeModalBookId;
      $("book-detail-modal").close();
      if (id) duplicateBook(id);
    });

    // Barcode Scanner
    $("btn-scan-bookno").addEventListener("click", () => openScanner("bookNumber"));
    $("btn-scan-catalog").addEventListener("click", () => openScanner("catalog"));
    $("btn-scan-loan").addEventListener("click", () => openScanner("loan"));
    $("btn-close-scanner").addEventListener("click", closeScanner);
    $("scanner-modal").addEventListener("cancel", () => stopScannerStream());
    $("scanner-camera-select").addEventListener("change", (e) => {
      startCameraScanner(e.target.value);
    });
    $("scanner-manual-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const val = $("scanner-manual-input").value.trim();
      if (!val) return;
      playScanBeep();
      closeScanner();
      handleScannedBarcode(val, scannerState.mode);
    });

    $("loan-barcode-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const val = $("loan-barcode-input").value.trim();
        if (val) {
          processLoanScan(val);
          $("loan-barcode-input").value = "";
        }
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "F2") {
        e.preventDefault();
        const activePanel = document.querySelector(".tab-panel.active")?.id;
        if (activePanel === "tab-circulation") openScanner("loan");
        else if (activePanel === "tab-checkup") openScanner("checkup");
        else if (activePanel === "tab-entry") openScanner("bookNumber");
        else openScanner("catalog");
      }
    });

    // Books Available Checkup
    $("checkup-search").addEventListener("input", renderCheckup);
    $("checkup-section-filter").addEventListener("change", renderCheckup);
    $("checkup-letter-filter").addEventListener("change", renderCheckup);
    $("checkup-status-filter").addEventListener("change", renderCheckup);
    $("btn-scan-checkup").addEventListener("click", () => openScanner("checkup"));
    $("btn-reset-checkup").addEventListener("click", async () => {
      try {
        await sbResetAllVerified();
        state.verifiedBookIds = [];
        saveState();
        renderCheckup();
        renderAnalytics();
        showToast("Shelf checkup verification reset in Supabase.");
      } catch (err) {
        showToast(`Reset failed: ${err.message}`);
      }
    });
    $("checkup-sections-bar").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-checkup-section]");
      if (!chip) return;
      $("checkup-section-filter").value = chip.dataset.checkupSection;
      renderCheckup();
    });
    $("checkup-tbody").addEventListener("change", (e) => {
      const cb = e.target.closest("[data-checkup-verify]");
      if (!cb) return;
      toggleBookVerified(cb.dataset.checkupVerify, cb.checked);
    });
    $("checkup-tbody").addEventListener("click", (e) => {
      const viewEl = e.target.closest("[data-checkup-view]");
      if (viewEl) {
        openBookModal(viewEl.dataset.checkupView);
        return;
      }
      const issueBtn = e.target.closest("[data-checkup-issue]");
      if (issueBtn) {
        const bookId = issueBtn.dataset.checkupIssue;
        document.querySelector('.nav-tab[data-tab="circulation"]').click();
        $("loan-book").value = bookId;
        $("loan-member").focus();
        return;
      }
      const retBtn = e.target.closest("[data-checkup-return]");
      if (retBtn) {
        returnLoan(retBtn.dataset.checkupReturn);
      }
    });

    // Members
    $("member-form").addEventListener("submit", handleMemberSubmit);
    $("btn-reset-member-form").addEventListener("click", resetMemberForm);
    $("btn-cancel-member-edit").addEventListener("click", resetMemberForm);
    $("btn-gen-member-code").addEventListener("click", () => {
      $("member-code").value = nextCode(state.members, "memberCode", "MEM", 3);
    });
    $("member-search").addEventListener("input", renderMembers);
    $("members-tbody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-member-action]");
      if (!btn) return;
      const { memberAction, id } = btn.dataset;
      if (memberAction === "edit") startEditMember(id);
      if (memberAction === "delete") deleteMember(id);
    });

    // Loans
    $("loan-form").addEventListener("submit", handleLoanSubmit);
    $("loan-search").addEventListener("input", renderLoans);
    $("filter-loan-status").addEventListener("change", renderLoans);
    $("loans-tbody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-loan-return]");
      if (!btn) return;
      returnLoan(btn.dataset.loanReturn);
    });

    // Dashboard Showcase & Quick Actions
    $("btn-focus-entry").addEventListener("click", () => {
      document.querySelector('.nav-tab[data-tab="entry"]').click();
      $("book-title").focus();
    });
    $("btn-mobile-tools").addEventListener("click", () => {
      const drawer = $("sidebar-drawer");
      const btn = $("btn-mobile-tools");
      const isOpen = drawer.classList.toggle("open");
      btn.setAttribute("aria-expanded", String(isOpen));
    });
    $("btn-open-checkup").addEventListener("click", () => {
      document.querySelector('.nav-tab[data-tab="checkup"]').click();
    });
    $("btn-open-analytics").addEventListener("click", () => {
      document.querySelector('.nav-tab[data-tab="analytics"]').click();
    });
    $("analytics-member-filter").addEventListener("change", renderAnalytics);
    $("btn-export-analytics-csv").addEventListener("click", exportAnalyticsCSV);
    $("btn-quick-scan-card").addEventListener("click", () => {
      openScanner("bookNumber");
    });
    $("book-covers-strip").addEventListener("click", (e) => {
      const tile = e.target.closest("[data-showcase-view]");
      if (tile) openBookModal(tile.dataset.showcaseView);
    });
    $("recent-books-list").addEventListener("click", (e) => {
      const item = e.target.closest("[data-recent-view]");
      if (item) openBookModal(item.dataset.recentView);
    });
    $("authors-strip").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-author-filter]");
      if (!chip) return;
      const author = chip.dataset.authorFilter;
      const cur = $("catalog-search").value.trim();
      $("catalog-search").value = cur.toLowerCase() === author.toLowerCase() ? "" : author;
      renderCatalog();
    });
    $("btn-clear-author-filter").addEventListener("click", () => {
      $("catalog-search").value = "";
      renderCatalog();
    });

    // Supabase Cloud Settings
    $("btn-open-supabase").addEventListener("click", openSupabaseModal);
    $("btn-cloud-status").addEventListener("click", openSupabaseModal);
    $("btn-close-supabase").addEventListener("click", () => $("supabase-modal").close());
    $("btn-sb-toggle-key").addEventListener("click", () => {
      const inp = $("sb-key");
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      $("btn-sb-toggle-key").textContent = show ? "Hide" : "Show";
    });
    $("btn-sb-copy-sql").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(SUPABASE_SCHEMA_SQL);
        showToast("Copied Supabase SQL schema to clipboard.");
      } catch (_) {
        showToast("Select and copy the SQL text manually.");
      }
    });
    $("supabase-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errBox = $("sb-form-error");
      const url = $("sb-url").value.trim().replace(/\/+$/, "");
      const key = $("sb-key").value.trim();
      if (!url || !/^https?:\/\/.+/i.test(url)) {
        showError(errBox, "Enter a valid Supabase Project URL (e.g. https://xxxx.supabase.co).");
        $("sb-url").focus();
        return;
      }
      if (!key) {
        showError(errBox, "Enter your Supabase Anon / Publishable Key.");
        $("sb-key").focus();
        return;
      }

      showError(errBox, "");
      const prevUrl = state.supabase.url;
      const prevKey = state.supabase.key;
      state.supabase = { url, key, connected: false };

      try {
        await sbRequest("library_books?select=id&limit=1");
        state.supabase.connected = true;
        saveSupabaseConfig();
        await pullFromSupabase({ silent: false });
        $("supabase-modal").close();
      } catch (err) {
        state.supabase = { url: prevUrl, key: prevKey, connected: Boolean(prevUrl && prevKey && state.supabase.connected) };
        updateCloudStatusUi("error", "Connection Failed");
        showError(
          errBox,
          `Connection failed: ${err.message}. Make sure you ran the SQL setup script in your Supabase SQL Editor.`
        );
      }
    });
    $("btn-sb-pull").addEventListener("click", async () => {
      const errBox = $("sb-form-error");
      showError(errBox, "");
      try {
        await pullFromSupabase({ silent: false });
        $("supabase-modal").close();
      } catch (err) {
        showError(errBox, `Refresh failed: ${err.message}`);
      }
    });

    // Topbar & Footer
    $("theme-select").addEventListener("change", (e) => {
      applyTheme(e.target.value, true);
    });
    $("btn-seed-sample").addEventListener("click", loadSampleData);
    $("btn-export-csv").addEventListener("click", exportCSV);
    $("btn-export-json").addEventListener("click", exportJSON);
    $("import-file-input").addEventListener("change", handleImportFile);
    $("btn-print-catalog").addEventListener("click", () => window.print());
    $("btn-clear-all").addEventListener("click", async () => {
      if (!confirm("Erase ALL books, members, and circulation records from Supabase?")) return;
      try {
        updateCloudStatusUi("syncing", "Resetting...");
        await sbRequest("library_loans?id=neq.__none__", { method: "DELETE" });
        await sbRequest("library_books?id=neq.__none__", { method: "DELETE" });
        await sbRequest("library_members?id=neq.__none__", { method: "DELETE" });
        state.books = [];
        state.members = [];
        state.loans = [];
        state.verifiedBookIds = [];
        saveState();
        renderAll();
        resetBookForm();
        resetMemberForm();
        updateCloudStatusUi("connected", "Online");
        showToast("All library data cleared from Supabase.");
      } catch (err) {
        updateCloudStatusUi("error", "Supabase Error");
        showToast(`Reset failed: ${err.message}`);
      }
    });
  }

  function applyTheme(themeName, notify = false) {
    const theme = VALID_THEMES.includes(themeName) ? themeName : "british-library";
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    const sel = $("theme-select");
    if (sel) sel.value = theme;
    if (notify) {
      const label = sel?.options[sel.selectedIndex]?.textContent?.replace(/^Theme:\s*/i, "") || theme;
      showToast(`Switched to ${label} theme`);
    }
  }

  function loadTheme() {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    applyTheme(saved || "british-library", false);
  }

  // ---------- Init ----------
  async function bootstrapApp() {
    populateLetterCategorySelects();
    loadTheme();
    loadState();
    loadSupabaseConfig();
    bindEvents();
    renderAll();
    resetBookForm();
    resetMemberForm();

    const params = new URLSearchParams(window.location.search);
    const previewSec = Number(params.get("previewLaunch") || 0);
    if (previewSec > 0 && previewSec <= 30) {
      requestedGateDurationMs = Math.round(previewSec * 1000);
      window.history.replaceState({}, "", window.location.pathname);
    }

    if (hasValidPinSession()) {
      await enterDashboard({ animateLaunch: previewSec > 0 });
    } else {
      showLockScreen();
    }
  }

  bootstrapApp();
})();
