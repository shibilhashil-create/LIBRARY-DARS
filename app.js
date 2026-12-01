(() => {
  "use strict";

  const STORAGE_KEY = "foliodesk_library_v1";
  const THEME_STORAGE_KEY = "foliodesk_theme_v2";
  const SUPABASE_STORAGE_KEY = "foliodesk_supabase_v1";
  const VALID_THEMES = ["violet", "midnight", "sapphire", "burgundy", "emerald"];

  const state = {
    books: [],
    members: [],
    loans: [],
    verifiedBookIds: [],
    darsMembersSeeded: false,
    sort: { key: "accessionNo", dir: "asc" },
    activeModalBookId: null,
    supabase: { url: "", key: "", connected: false },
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

  // ---------- Persistence ----------
  function saveState() {
    const payload = {
      books: state.books,
      members: state.members,
      loans: state.loans,
      verifiedBookIds: state.verifiedBookIds,
      darsMembersSeeded: Boolean(state.darsMembersSeeded),
      updatedAt: new Date().toISOString(),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    const status = $("storage-status");
    if (status) {
      status.textContent = `Saved at ${new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })}`;
    }
  }

  function seedDarsMembers({ replaceSamplePlaceholders = false } = {}) {
    if (replaceSamplePlaceholders) {
      const sampleNames = new Set(["aarav mehta", "dr. priya nair"]);
      state.members = state.members.filter((m) => {
        const isPlaceholder = sampleNames.has(String(m.name || "").trim().toLowerCase());
        if (!isPlaceholder) return true;
        const hasLoans = state.loans.some((l) => l.memberId === m.id);
        return hasLoans;
      });
    }

    const existingNames = new Set(
      state.members.map((m) => String(m.name || "").trim().toUpperCase())
    );
    for (const rawName of DARS_DEFAULT_MEMBERS) {
      const name = rawName.trim();
      if (existingNames.has(name.toUpperCase())) continue;
      state.members.push({
        id: uid("mem"),
        memberCode: nextCode(state.members, "memberCode", "MEM", 3),
        type: "Student",
        name,
        phone: "",
        email: "",
        department: "Madinul Uloom Dars",
        createdAt: new Date().toISOString(),
      });
      existingNames.add(name.toUpperCase());
    }
    state.darsMembersSeeded = true;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.books)) state.books = parsed.books;
        if (Array.isArray(parsed.members)) state.members = parsed.members;
        if (Array.isArray(parsed.loans)) state.loans = parsed.loans;
        if (Array.isArray(parsed.verifiedBookIds)) state.verifiedBookIds = parsed.verifiedBookIds;
        state.darsMembersSeeded = Boolean(parsed.darsMembersSeeded);
      }
    } catch (err) {
      console.error("Failed to read saved library data:", err);
    }

    if (!state.darsMembersSeeded) {
      seedDarsMembers({ replaceSamplePlaceholders: true });
      saveState();
    }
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

    const heroSummary = $("hero-summary-text");
    if (heroSummary) {
      heroSummary.textContent = `${totalTitles} title${totalTitles === 1 ? "" : "s"} cataloged · ${availableCopies} available on shelf · ${totalMembers} members`;
    }
  }

  // ---------- Book Entry & Catalog ----------
  function resetBookForm({ keepRapidFocus = false } = {}) {
    const form = $("book-form");
    form.reset();
    $("book-edit-id").value = "";
    $("form-heading").textContent = "New Book Entry";
    $("btn-save-book").textContent = "Save Book Record";
    $("btn-cancel-edit").hidden = true;
    showError($("book-form-error"), "");

    $("book-accession").value = nextCode(state.books, "accessionNo", "LIB", 4);
    if (keepRapidFocus && $("rapid-entry-toggle").checked) {
      $("book-title").focus();
    } else {
      $("book-accession").focus();
    }
  }

  const LETTER_CATEGORIES = Array.from({ length: 25 }, (_, i) => String.fromCharCode(65 + i)); // A to Y

  function populateLetterCategorySelects() {
    const formSelect = $("book-letter-category");
    if (formSelect && formSelect.options.length <= 1) {
      formSelect.innerHTML =
        `<option value="">-- Select A–Y --</option>` +
        LETTER_CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join("");
    }
    const catalogFilter = $("filter-letter-category");
    if (catalogFilter && catalogFilter.options.length <= 1) {
      catalogFilter.innerHTML =
        `<option value="">All Categories (A–Y)</option>` +
        LETTER_CATEGORIES.map((c) => `<option value="${c}">Category ${c}</option>`).join("");
    }
    const checkupFilter = $("checkup-letter-filter");
    if (checkupFilter && checkupFilter.options.length <= 1) {
      checkupFilter.innerHTML =
        `<option value="">All A–Y</option>` +
        LETTER_CATEGORIES.map((c) => `<option value="${c}">Category ${c}</option>`).join("");
    }
  }

  function startEditBook(bookId) {
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return;
    $("book-edit-id").value = book.id;
    $("book-accession").value = book.accessionNo || "";
    $("book-title").value = book.title || "";
    $("book-category").value = book.category || "";
    $("book-letter-category").value = book.letterCategory || "";
    $("book-author").value = book.author || "";
    $("book-publisher").value = book.publisher || "";

    $("form-heading").textContent = `Edit: ${book.accessionNo}`;
    $("btn-save-book").textContent = "Update Record";
    $("btn-cancel-edit").hidden = false;
    showError($("book-form-error"), "");

    document.querySelector('.nav-tab[data-tab="catalog"]').click();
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
    showToast("Loaded fields as a new entry with next Book Number.");
  }

  function handleBookSubmit(e) {
    e.preventDefault();
    const errBox = $("book-form-error");
    const editId = $("book-edit-id").value.trim();

    const accessionNo = $("book-accession").value.trim();
    const title = $("book-title").value.trim();
    const category = $("book-category").value.trim();
    const letterCategory = $("book-letter-category").value;
    const author = $("book-author").value.trim();
    const publisher = $("book-publisher").value.trim();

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
      showError(errBox, "Book Section is required.");
      $("book-category").focus();
      return;
    }
    if (!author) {
      showError(errBox, "Author is required.");
      $("book-author").focus();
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

    if (editId) {
      const idx = state.books.findIndex((b) => b.id === editId);
      if (idx !== -1) {
        state.books[idx] = {
          ...state.books[idx],
          accessionNo,
          title,
          category,
          letterCategory,
          author,
          publisher,
          copies: Math.max(1, Number(state.books[idx].copies) || 1),
          updatedAt: new Date().toISOString(),
        };
        saveState();
        renderAll();
        resetBookForm({ keepRapidFocus: false });
        showToast(`Updated "${title}"`);
        syncBookUpsert(state.books[idx]);
      }
      return;
    }

    const newBook = {
      id: uid("bk"),
      accessionNo,
      title,
      category,
      letterCategory,
      author,
      publisher,
      copies: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    state.books.unshift(newBook);
    saveState();
    renderAll();
    resetBookForm({ keepRapidFocus: true });
    showToast(`Added "${title}" (${accessionNo})`);
    syncBookUpsert(newBook);
  }

  function deleteBook(bookId) {
    const book = state.books.find((b) => b.id === bookId);
    if (!book) return;
    const activeLoans = getActiveLoansForBook(bookId);
    if (activeLoans > 0) {
      showToast("Cannot delete a book while copies are issued out.");
      return;
    }
    if (!confirm(`Delete "${book.title}" (${book.accessionNo}) from the catalog?`)) return;

    state.books = state.books.filter((b) => b.id !== bookId);
    state.loans = state.loans.filter((l) => l.bookId !== bookId);
    state.verifiedBookIds = state.verifiedBookIds.filter((id) => id !== bookId);
    if ($("book-edit-id").value === bookId) {
      resetBookForm();
    }
    saveState();
    renderAll();
    showToast(`Deleted "${book.title}"`);
    syncDeleteRecord("library_books", bookId);
  }

  function renderCategoryFilterOptions() {
    const select = $("filter-category");
    const current = select.value;
    const categories = Array.from(
      new Set(state.books.map((b) => b.category).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));

    select.innerHTML = `<option value="">All Sections</option>` +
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
      return;
    }

    empty.hidden = true;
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
            <td><span class="mono">${escapeHtml(book.accessionNo)}</span></td>
            <td>
              <div class="cell-title" data-action="view" data-id="${escapeHtml(book.id)}">${escapeHtml(book.title)}</div>
            </td>
            <td>${escapeHtml(book.author)}</td>
            <td>${escapeHtml(book.publisher || "—")}</td>
            <td><span class="pill pill-neutral">${escapeHtml(book.category)}</span></td>
            <td>${book.letterCategory ? `<span class="pill pill-neutral mono">${escapeHtml(book.letterCategory)}</span>` : `<span class="cell-sub">—</span>`}</td>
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
            return `
              <div class="cover-tile" data-showcase-view="${escapeHtml(book.id)}" title="${escapeHtml(book.title)}">
                <div class="cover-spine" style="background:${gradient}">
                  <span class="cover-code">${escapeHtml(book.accessionNo)}</span>
                  <span class="cover-cat">${badge}</span>
                </div>
                <div class="cover-title">${escapeHtml(book.title)}</div>
                <div class="cover-author">${escapeHtml(book.author)}</div>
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
            return `
              <div class="recent-item" data-recent-view="${escapeHtml(book.id)}">
                <div class="recent-badge" style="background:${bg}">${escapeHtml(book.letterCategory || book.accessionNo.slice(-2))}</div>
                <div class="recent-info">
                  <div class="recent-title">${escapeHtml(book.title)}</div>
                  <div class="recent-sub">${escapeHtml(book.accessionNo)} &middot; ${escapeHtml(book.author)}</div>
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
      ["Book Section", book.category],
      ["Category (A–Y)", book.letterCategory || "—"],
      ["Author", book.author],
      ["Publisher", book.publisher || "—"],
      ["Status", avail > 0 ? `Available (${avail}/${total})` : "Issued Out"],
    ];

    $("modal-book-body").innerHTML = `<div class="detail-grid">${fields
      .map(
        ([k, v]) =>
          `<div class="detail-label">${escapeHtml(k)}</div><div class="detail-value">${escapeHtml(v)}</div>`
      )
      .join("")}</div>`;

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

  function handleMemberSubmit(e) {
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

    if (editId) {
      const idx = state.members.findIndex((m) => m.id === editId);
      if (idx !== -1) {
        state.members[idx] = {
          ...state.members[idx],
          memberCode,
          type,
          name,
          phone,
          email,
          department,
        };
        saveState();
        renderAll();
        resetMemberForm();
        showToast(`Updated member "${name}"`);
        syncMemberUpsert(state.members[idx]);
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
    state.members.unshift(newMember);
    saveState();
    renderAll();
    resetMemberForm();
    showToast(`Registered member "${name}"`);
    syncMemberUpsert(newMember);
  }

  function deleteMember(memberId) {
    const member = state.members.find((m) => m.id === memberId);
    if (!member) return;
    if (getActiveLoansForMember(memberId) > 0) {
      showToast("Cannot delete member with unreturned books.");
      return;
    }
    if (!confirm(`Delete member "${member.name}" (${member.memberCode})?`)) return;
    state.members = state.members.filter((m) => m.id !== memberId);
    if ($("member-edit-id").value === memberId) resetMemberForm();
    saveState();
    renderAll();
    showToast(`Deleted member "${member.name}"`);
    syncDeleteRecord("library_members", memberId);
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

  function handleLoanSubmit(e) {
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
    state.loans.unshift(newLoan);

    saveState();
    $("loan-remarks").value = "";
    renderAll();
    showToast(`Issued "${book.title}"`);
    syncLoanUpsert(newLoan);
  }

  function returnLoan(loanId) {
    const loan = state.loans.find((l) => l.id === loanId);
    if (!loan || loan.returnedAt) return;
    loan.returnedAt = todayISO(0);
    saveState();
    renderAll();
    showToast("Book marked as returned.");
    syncLoanUpsert(loan);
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
    reader.onload = () => {
      try {
        const content = String(reader.result || "");
        if (file.name.toLowerCase().endsWith(".json")) {
          const parsed = JSON.parse(content);
          if (!Array.isArray(parsed.books)) throw new Error("Invalid JSON backup format.");
          if (!confirm(`Import ${parsed.books.length} books from JSON? Existing data will be replaced.`)) {
            return;
          }
          state.books = parsed.books;
          state.members = Array.isArray(parsed.members) ? parsed.members : [];
          state.loans = Array.isArray(parsed.loans) ? parsed.loans : [];
          saveState();
          renderAll();
          resetBookForm();
          resetMemberForm();
          showToast(`Imported ${state.books.length} books from JSON.`);
          if (isSupabaseConnected()) pushLocalToSupabase({ silent: true });
          return;
        }

        // CSV import merges books into catalog
        const rows = parseCSV(content);
        if (rows.length < 2) throw new Error("CSV file has no data rows.");
        const headers = rows[0].map((h) => h.trim().toLowerCase());
        const findCol = (...names) => headers.findIndex((h) => names.includes(h));

        const idxTitle = findCol("book name", "title", "book title");
        const idxAuthor = findCol("author", "author(s)", "authors");
        if (idxTitle === -1 || idxAuthor === -1) {
          throw new Error('CSV must include "Book Name" and "Author" columns.');
        }

        let added = 0;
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
          if (!accessionNo || state.books.some((b) => b.accessionNo.toLowerCase() === accessionNo.toLowerCase())) {
            accessionNo = nextCode(state.books, "accessionNo", "LIB", 4);
          }

          const hasBookSection = findCol("book section", "booksection", "subject") !== -1;
          const letterCategory = hasBookSection
            ? get("category", "letter category", "category (a-y)")
            : get("letter category", "category (a-y)");

          state.books.push({
            id: uid("bk"),
            accessionNo,
            title,
            author,
            publisher: get("publisher"),
            category: get("book section", "booksection", "subject") || (!hasBookSection ? get("category") : "") || "General",
            letterCategory: LETTER_CATEGORIES.includes(letterCategory.toUpperCase()) ? letterCategory.toUpperCase() : "",
            copies: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
          added++;
        }

        saveState();
        renderAll();
        resetBookForm();
        showToast(`Imported ${added} books from CSV.`);
        if (isSupabaseConnected()) pushLocalToSupabase({ silent: true });
      } catch (err) {
        alert(`Import failed: ${err.message}`);
      } finally {
        e.target.value = "";
      }
    };
    reader.readAsText(file);
  }

  // ---------- Sample Data ----------
  function loadSampleData() {
    if (
      (state.books.length > 0 || state.members.length > 0) &&
      !confirm("Append sample books and members to your catalog?")
    ) {
      return;
    }

    const sampleBooks = [
      {
        id: uid("bk"),
        accessionNo: nextCode(state.books, "accessionNo", "LIB", 4),
        isbn: "978-0-262-04630-5",
        title: "Introduction to Algorithms",
        author: "Thomas H. Cormen, Charles E. Leiserson",
        publisher: "MIT Press",
        year: 2022,
        edition: "4th Ed.",
        pages: 1312,
        category: "Computer Science",
        callNo: "005.1 COR",
        shelf: "Rack A-01",
        copies: 3,
        price: 85.0,
        language: "English",
        condition: "New",
        notes: "Core CS reference",
      },
      {
        id: uid("bk"),
        accessionNo: "",
        isbn: "978-0-14-044913-6",
        title: "The Brothers Karamazov",
        author: "Fyodor Dostoevsky",
        publisher: "Penguin Classics",
        year: 2003,
        edition: "Rev. Ed.",
        pages: 824,
        category: "Literature & Fiction",
        callNo: "891.73 DOS",
        shelf: "Rack B-04",
        copies: 2,
        price: 18.5,
        language: "English",
        condition: "Good",
        notes: "Translated by David McDuff",
      },
      {
        id: uid("bk"),
        accessionNo: "",
        isbn: "978-0-19-878860-7",
        title: "Linear Algebra Done Right",
        author: "Sheldon Axler",
        publisher: "Springer",
        year: 2024,
        edition: "4th Ed.",
        pages: 390,
        category: "Mathematics",
        callNo: "512.5 AXL",
        shelf: "Rack C-02",
        copies: 2,
        price: 45.0,
        language: "English",
        condition: "Good",
        notes: "",
      },
    ];

    for (const b of sampleBooks) {
      if (!b.accessionNo) b.accessionNo = nextCode(state.books, "accessionNo", "LIB", 4);
      state.books.push({
        ...b,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }

    if (state.members.length === 0) {
      seedDarsMembers();
    }

    saveState();
    renderAll();
    resetBookForm();
    resetMemberForm();
    showToast("Sample library records loaded.");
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

  function handleScannedBarcode(rawCode, mode) {
    const code = String(rawCode || "").trim();
    if (!code) return;

    if (mode === "bookNumber") {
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
          state.verifiedBookIds.push(book.id);
          saveState();
          syncBookVerified(book.id, true);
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
            <td><div class="cell-title" data-checkup-view="${escapeHtml(book.id)}">${escapeHtml(book.title)}</div></td>
            <td>${escapeHtml(book.author)}</td>
            <td>${escapeHtml(book.publisher || "—")}</td>
            <td><span class="pill pill-neutral">${escapeHtml(book.category)}</span></td>
            <td>${book.letterCategory ? `<span class="pill pill-neutral mono">${escapeHtml(book.letterCategory)}</span>` : `<span class="cell-sub">—</span>`}</td>
            <td>${availHtml}</td>
            <td class="actions-col">${actionHtml}</td>
          </tr>
        `;
      })
      .join("");
  }

  function toggleBookVerified(bookId, checked) {
    const set = new Set(state.verifiedBookIds);
    if (checked) set.add(bookId);
    else set.delete(bookId);
    state.verifiedBookIds = Array.from(set);
    saveState();
    renderCheckup();
    syncBookVerified(bookId, checked);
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
  copies integer not null default 1,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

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
end $$;`;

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
        state.supabase = {
          url: String(parsed.url || "").trim().replace(/\/+$/, ""),
          key: String(parsed.key || "").trim(),
          connected: Boolean(parsed.connected),
        };
      } else {
        state.supabase = { ...DEFAULT_SUPABASE_CONFIG };
        saveSupabaseConfig();
      }
    } catch (_) {
      state.supabase = { ...DEFAULT_SUPABASE_CONFIG };
    }
    updateCloudStatusUi(
      isSupabaseConnected() ? "connected" : "local",
      isSupabaseConnected() ? "Supabase Synced" : "Local Only"
    );
  }

  function saveSupabaseConfig() {
    localStorage.setItem(SUPABASE_STORAGE_KEY, JSON.stringify(state.supabase));
  }

  function updateCloudStatusUi(mode, label) {
    const pill = $("btn-cloud-status");
    const text = $("cloud-status-text");
    const modalStatus = $("sb-modal-status");
    const pullBtn = $("btn-sb-pull");
    const disconnectBtn = $("btn-sb-disconnect");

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
    const showConn = isSupabaseConnected();
    if (pullBtn) pullBtn.hidden = !showConn;
    if (disconnectBtn) disconnectBtn.hidden = !showConn;
  }

  function bookToRow(b) {
    return {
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

  async function sbRequest(path, { method = "GET", body = null, prefer = "" } = {}) {
    const { url, key } = state.supabase;
    if (!url || !key) throw new Error("Supabase URL and Key are required.");
    const headers = {
      apikey: key,
      "Content-Type": "application/json",
    };
    if (!key.startsWith("sb_")) {
      headers.Authorization = `Bearer ${key}`;
    }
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

  async function pullFromSupabase({ silent = false, seedIfRemoteEmpty = false } = {}) {
    if (!state.supabase.url || !state.supabase.key) return false;
    updateCloudStatusUi("syncing", "Syncing...");
    try {
      const [bookRows, memberRows, loanRows] = await Promise.all([
        sbRequest("library_books?select=*&order=created_at.desc"),
        sbRequest("library_members?select=*&order=created_at.desc"),
        sbRequest("library_loans?select=*&order=created_at.desc"),
      ]);

      const remoteEmpty =
        (!bookRows || bookRows.length === 0) &&
        (!memberRows || memberRows.length === 0);
      if (seedIfRemoteEmpty && remoteEmpty && (state.books.length > 0 || state.members.length > 0)) {
        await pushLocalToSupabase({ silent: true });
        return true;
      }

      state.books = Array.isArray(bookRows) ? bookRows.map(rowToBook) : [];
      state.verifiedBookIds = Array.isArray(bookRows)
        ? bookRows.filter((r) => r.verified).map((r) => r.id)
        : [];
      state.members = Array.isArray(memberRows) ? memberRows.map(rowToMember) : [];
      state.loans = Array.isArray(loanRows) ? loanRows.map(rowToLoan) : [];
      if (state.members.length > 0) state.darsMembersSeeded = true;

      saveState();
      renderAll();
      resetBookForm();
      resetMemberForm();
      updateCloudStatusUi("connected", "Supabase Synced");
      if (!silent) {
        showToast(`Synced ${state.books.length} books & ${state.members.length} members from Supabase.`);
      }
      return true;
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      if (!silent) throw err;
      showToast(`Supabase sync failed: ${err.message}`);
      return false;
    }
  }

  async function pushLocalToSupabase({ silent = false } = {}) {
    if (!state.supabase.url || !state.supabase.key) return false;
    updateCloudStatusUi("syncing", "Uploading...");
    try {
      if (state.books.length > 0) {
        await sbRequest("library_books?on_conflict=id", {
          method: "POST",
          body: state.books.map(bookToRow),
          prefer: "resolution=merge-duplicates",
        });
      }
      if (state.members.length > 0) {
        await sbRequest("library_members?on_conflict=id", {
          method: "POST",
          body: state.members.map(memberToRow),
          prefer: "resolution=merge-duplicates",
        });
      }
      if (state.loans.length > 0) {
        await sbRequest("library_loans?on_conflict=id", {
          method: "POST",
          body: state.loans.map(loanToRow),
          prefer: "resolution=merge-duplicates",
        });
      }
      updateCloudStatusUi("connected", "Supabase Synced");
      if (!silent) {
        showToast(`Uploaded ${state.books.length} books, ${state.members.length} members & ${state.loans.length} loans to Supabase.`);
      }
      return true;
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      if (!silent) throw err;
      showToast(`Supabase upload failed: ${err.message}`);
      return false;
    }
  }

  async function syncBookUpsert(book) {
    if (!isSupabaseConnected()) return;
    try {
      updateCloudStatusUi("syncing", "Syncing...");
      await sbRequest("library_books?on_conflict=id", {
        method: "POST",
        body: [bookToRow(book)],
        prefer: "resolution=merge-duplicates",
      });
      updateCloudStatusUi("connected", "Supabase Synced");
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      showToast(`Cloud save failed: ${err.message}`);
    }
  }

  async function syncBookVerified(bookId, verified) {
    if (!isSupabaseConnected()) return;
    try {
      await sbRequest(`library_books?id=eq.${encodeURIComponent(bookId)}`, {
        method: "PATCH",
        body: { verified: Boolean(verified), updated_at: new Date().toISOString() },
      });
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      showToast(`Cloud checkup sync failed: ${err.message}`);
    }
  }

  async function syncResetAllVerified() {
    if (!isSupabaseConnected()) return;
    try {
      await sbRequest("library_books?verified=eq.true", {
        method: "PATCH",
        body: { verified: false, updated_at: new Date().toISOString() },
      });
      updateCloudStatusUi("connected", "Supabase Synced");
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      showToast(`Cloud reset sync failed: ${err.message}`);
    }
  }

  async function syncMemberUpsert(member) {
    if (!isSupabaseConnected()) return;
    try {
      updateCloudStatusUi("syncing", "Syncing...");
      await sbRequest("library_members?on_conflict=id", {
        method: "POST",
        body: [memberToRow(member)],
        prefer: "resolution=merge-duplicates",
      });
      updateCloudStatusUi("connected", "Supabase Synced");
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      showToast(`Cloud member sync failed: ${err.message}`);
    }
  }

  async function syncLoanUpsert(loan) {
    if (!isSupabaseConnected()) return;
    try {
      updateCloudStatusUi("syncing", "Syncing...");
      await sbRequest("library_loans?on_conflict=id", {
        method: "POST",
        body: [loanToRow(loan)],
        prefer: "resolution=merge-duplicates",
      });
      updateCloudStatusUi("connected", "Supabase Synced");
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      showToast(`Cloud loan sync failed: ${err.message}`);
    }
  }

  async function syncDeleteRecord(table, id) {
    if (!isSupabaseConnected()) return;
    try {
      updateCloudStatusUi("syncing", "Syncing...");
      await sbRequest(`${table}?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      updateCloudStatusUi("connected", "Supabase Synced");
    } catch (err) {
      updateCloudStatusUi("error", "Sync Error");
      showToast(`Cloud delete failed: ${err.message}`);
    }
  }

  function openSupabaseModal() {
    $("sb-url").value = state.supabase.url || "";
    $("sb-key").value = state.supabase.key || "";
    $("sb-sql-preview").textContent = SUPABASE_SCHEMA_SQL;
    showError($("sb-form-error"), "");
    updateCloudStatusUi(
      isSupabaseConnected() ? "connected" : "local",
      isSupabaseConnected() ? "Connected to Supabase" : "Not Connected (Local Storage)"
    );
    $("supabase-modal").showModal();
  }

  // ---------- Render All ----------
  function renderAll() {
    renderStats();
    renderCatalog();
    renderCheckup();
    renderMembers();
    populateLoanSelects();
    renderLoans();
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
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

    $("btn-close-modal").addEventListener("click", () => $("book-detail-modal").close());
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
        else openScanner("bookNumber");
      }
    });

    // Books Available Checkup
    $("checkup-search").addEventListener("input", renderCheckup);
    $("checkup-section-filter").addEventListener("change", renderCheckup);
    $("checkup-letter-filter").addEventListener("change", renderCheckup);
    $("checkup-status-filter").addEventListener("change", renderCheckup);
    $("btn-scan-checkup").addEventListener("click", () => openScanner("checkup"));
    $("btn-reset-checkup").addEventListener("click", () => {
      state.verifiedBookIds = [];
      saveState();
      renderCheckup();
      showToast("Shelf checkup verification reset.");
      syncResetAllVerified();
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
      const formEl = $("book-form");
      if (formEl && window.innerWidth <= 1240) {
        formEl.scrollIntoView({ behavior: "smooth", block: "start" });
      }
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
        const remoteBooks = await sbRequest("library_books?select=id&limit=1");
        state.supabase.connected = true;
        saveSupabaseConfig();

        if (Array.isArray(remoteBooks) && remoteBooks.length === 0 && (state.books.length > 0 || state.members.length > 0)) {
          await pushLocalToSupabase({ silent: true });
          showToast("Connected & uploaded existing local library data to Supabase.");
        } else {
          await pullFromSupabase({ silent: false });
        }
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
    $("btn-sb-push").addEventListener("click", async () => {
      const errBox = $("sb-form-error");
      const url = $("sb-url").value.trim().replace(/\/+$/, "");
      const key = $("sb-key").value.trim();
      if (!url || !key) {
        showError(errBox, "Enter your Supabase Project URL and Key first.");
        return;
      }
      showError(errBox, "");
      state.supabase = { url, key, connected: true };
      try {
        await pushLocalToSupabase({ silent: false });
        saveSupabaseConfig();
        $("supabase-modal").close();
      } catch (err) {
        state.supabase.connected = false;
        showError(errBox, `Upload failed: ${err.message}`);
      }
    });
    $("btn-sb-pull").addEventListener("click", async () => {
      const errBox = $("sb-form-error");
      showError(errBox, "");
      try {
        await pullFromSupabase({ silent: false });
        $("supabase-modal").close();
      } catch (err) {
        showError(errBox, `Pull failed: ${err.message}`);
      }
    });
    $("btn-sb-disconnect").addEventListener("click", () => {
      state.supabase.connected = false;
      saveSupabaseConfig();
      updateCloudStatusUi("local", "Local Only");
      showToast("Disconnected from Supabase (keeping local copy).");
      $("supabase-modal").close();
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
    $("btn-clear-all").addEventListener("click", () => {
      if (!confirm("Erase ALL books, members, and circulation records from this browser?")) return;
      state.books = [];
      state.members = [];
      state.loans = [];
      state.verifiedBookIds = [];
      state.darsMembersSeeded = true;
      saveState();
      renderAll();
      resetBookForm();
      resetMemberForm();
      showToast("All library data cleared.");
    });
  }

  function applyTheme(themeName, notify = false) {
    const theme = VALID_THEMES.includes(themeName) ? themeName : "violet";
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
    applyTheme(saved || "violet", false);
  }

  // ---------- Init ----------
  populateLetterCategorySelects();
  loadTheme();
  loadState();
  loadSupabaseConfig();
  bindEvents();
  renderAll();
  resetBookForm();
  resetMemberForm();
  if (isSupabaseConnected()) {
    pullFromSupabase({ silent: true, seedIfRemoteEmpty: true });
  }
})();
