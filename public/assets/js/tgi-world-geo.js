/* Worldwide Country, State/Province & City Cascading Picker (Zero Default Address) */
(function () {
  const WORLD_COUNTRIES = [{"c":"AF","n":"Afghanistan","p":"93"},{"c":"AX","n":"Aland Islands","p":"+358-18"},{"c":"AL","n":"Albania","p":"355"},{"c":"DZ","n":"Algeria","p":"213"},{"c":"AS","n":"American Samoa","p":"+1-684"},{"c":"AD","n":"Andorra","p":"376"},{"c":"AO","n":"Angola","p":"244"},{"c":"AI","n":"Anguilla","p":"+1-264"},{"c":"AQ","n":"Antarctica","p":"672"},{"c":"AG","n":"Antigua And Barbuda","p":"+1-268"},{"c":"AR","n":"Argentina","p":"54"},{"c":"AM","n":"Armenia","p":"374"},{"c":"AW","n":"Aruba","p":"297"},{"c":"AU","n":"Australia","p":"61"},{"c":"AT","n":"Austria","p":"43"},{"c":"AZ","n":"Azerbaijan","p":"994"},{"c":"BS","n":"The Bahamas","p":"+1-242"},{"c":"BH","n":"Bahrain","p":"973"},{"c":"BD","n":"Bangladesh","p":"880"},{"c":"BB","n":"Barbados","p":"+1-246"},{"c":"BY","n":"Belarus","p":"375"},{"c":"BE","n":"Belgium","p":"32"},{"c":"BZ","n":"Belize","p":"501"},{"c":"BJ","n":"Benin","p":"229"},{"c":"BM","n":"Bermuda","p":"+1-441"},{"c":"BT","n":"Bhutan","p":"975"},{"c":"BO","n":"Bolivia","p":"591"},{"c":"BA","n":"Bosnia and Herzegovina","p":"387"},{"c":"BW","n":"Botswana","p":"267"},{"c":"BV","n":"Bouvet Island","p":"0055"},{"c":"BR","n":"Brazil","p":"55"},{"c":"IO","n":"British Indian Ocean Territory","p":"246"},{"c":"BN","n":"Brunei","p":"673"},{"c":"BG","n":"Bulgaria","p":"359"},{"c":"BF","n":"Burkina Faso","p":"226"},{"c":"BI","n":"Burundi","p":"257"},{"c":"KH","n":"Cambodia","p":"855"},{"c":"CM","n":"Cameroon","p":"237"},{"c":"CA","n":"Canada","p":"1"},{"c":"CV","n":"Cape Verde","p":"238"},{"c":"KY","n":"Cayman Islands","p":"+1-345"},{"c":"CF","n":"Central African Republic","p":"236"},{"c":"TD","n":"Chad","p":"235"},{"c":"CL","n":"Chile","p":"56"},{"c":"CN","n":"China","p":"86"},{"c":"CX","n":"Christmas Island","p":"61"},{"c":"CC","n":"Cocos (Keeling) Islands","p":"61"},{"c":"CO","n":"Colombia","p":"57"},{"c":"KM","n":"Comoros","p":"269"},{"c":"CG","n":"Congo","p":"242"},{"c":"CD","n":"Democratic Republic of the Congo","p":"243"},{"c":"CK","n":"Cook Islands","p":"682"},{"c":"CR","n":"Costa Rica","p":"506"},{"c":"CI","n":"Cote D'Ivoire (Ivory Coast)","p":"225"},{"c":"HR","n":"Croatia","p":"385"},{"c":"CU","n":"Cuba","p":"53"},{"c":"CY","n":"Cyprus","p":"357"},{"c":"CZ","n":"Czech Republic","p":"420"},{"c":"DK","n":"Denmark","p":"45"},{"c":"DJ","n":"Djibouti","p":"253"},{"c":"DM","n":"Dominica","p":"+1-767"},{"c":"DO","n":"Dominican Republic","p":"+1-809 and 1-829"},{"c":"TL","n":"East Timor","p":"670"},{"c":"EC","n":"Ecuador","p":"593"},{"c":"EG","n":"Egypt","p":"20"},{"c":"SV","n":"El Salvador","p":"503"},{"c":"GQ","n":"Equatorial Guinea","p":"240"},{"c":"ER","n":"Eritrea","p":"291"},{"c":"EE","n":"Estonia","p":"372"},{"c":"ET","n":"Ethiopia","p":"251"},{"c":"FK","n":"Falkland Islands","p":"500"},{"c":"FO","n":"Faroe Islands","p":"298"},{"c":"FJ","n":"Fiji Islands","p":"679"},{"c":"FI","n":"Finland","p":"358"},{"c":"FR","n":"France","p":"33"},{"c":"GF","n":"French Guiana","p":"594"},{"c":"PF","n":"French Polynesia","p":"689"},{"c":"TF","n":"French Southern Territories","p":"262"},{"c":"GA","n":"Gabon","p":"241"},{"c":"GM","n":"The Gambia","p":"220"},{"c":"GE","n":"Georgia","p":"995"},{"c":"DE","n":"Germany","p":"49"},{"c":"GH","n":"Ghana","p":"233"},{"c":"GI","n":"Gibraltar","p":"350"},{"c":"GR","n":"Greece","p":"30"},{"c":"GL","n":"Greenland","p":"299"},{"c":"GD","n":"Grenada","p":"+1-473"},{"c":"GP","n":"Guadeloupe","p":"590"},{"c":"GU","n":"Guam","p":"+1-671"},{"c":"GT","n":"Guatemala","p":"502"},{"c":"GG","n":"Guernsey and Alderney","p":"+44-1481"},{"c":"GN","n":"Guinea","p":"224"},{"c":"GW","n":"Guinea-Bissau","p":"245"},{"c":"GY","n":"Guyana","p":"592"},{"c":"HT","n":"Haiti","p":"509"},{"c":"HM","n":"Heard Island and McDonald Islands","p":"672"},{"c":"HN","n":"Honduras","p":"504"},{"c":"HK","n":"Hong Kong S.A.R.","p":"852"},{"c":"HU","n":"Hungary","p":"36"},{"c":"IS","n":"Iceland","p":"354"},{"c":"IN","n":"India","p":"91"},{"c":"ID","n":"Indonesia","p":"62"},{"c":"IR","n":"Iran","p":"98"},{"c":"IQ","n":"Iraq","p":"964"},{"c":"IE","n":"Ireland","p":"353"},{"c":"IL","n":"Israel","p":"972"},{"c":"IT","n":"Italy","p":"39"},{"c":"JM","n":"Jamaica","p":"+1-876"},{"c":"JP","n":"Japan","p":"81"},{"c":"JE","n":"Jersey","p":"+44-1534"},{"c":"JO","n":"Jordan","p":"962"},{"c":"KZ","n":"Kazakhstan","p":"7"},{"c":"KE","n":"Kenya","p":"254"},{"c":"KI","n":"Kiribati","p":"686"},{"c":"KP","n":"North Korea","p":"850"},{"c":"KR","n":"South Korea","p":"82"},{"c":"KW","n":"Kuwait","p":"965"},{"c":"KG","n":"Kyrgyzstan","p":"996"},{"c":"LA","n":"Laos","p":"856"},{"c":"LV","n":"Latvia","p":"371"},{"c":"LB","n":"Lebanon","p":"961"},{"c":"LS","n":"Lesotho","p":"266"},{"c":"LR","n":"Liberia","p":"231"},{"c":"LY","n":"Libya","p":"218"},{"c":"LI","n":"Liechtenstein","p":"423"},{"c":"LT","n":"Lithuania","p":"370"},{"c":"LU","n":"Luxembourg","p":"352"},{"c":"MO","n":"Macau S.A.R.","p":"853"},{"c":"MK","n":"Macedonia","p":"389"},{"c":"MG","n":"Madagascar","p":"261"},{"c":"MW","n":"Malawi","p":"265"},{"c":"MY","n":"Malaysia","p":"60"},{"c":"MV","n":"Maldives","p":"960"},{"c":"ML","n":"Mali","p":"223"},{"c":"MT","n":"Malta","p":"356"},{"c":"IM","n":"Man (Isle of)","p":"+44-1624"},{"c":"MH","n":"Marshall Islands","p":"692"},{"c":"MQ","n":"Martinique","p":"596"},{"c":"MR","n":"Mauritania","p":"222"},{"c":"MU","n":"Mauritius","p":"230"},{"c":"YT","n":"Mayotte","p":"262"},{"c":"MX","n":"Mexico","p":"52"},{"c":"FM","n":"Micronesia","p":"691"},{"c":"MD","n":"Moldova","p":"373"},{"c":"MC","n":"Monaco","p":"377"},{"c":"MN","n":"Mongolia","p":"976"},{"c":"ME","n":"Montenegro","p":"382"},{"c":"MS","n":"Montserrat","p":"+1-664"},{"c":"MA","n":"Morocco","p":"212"},{"c":"MZ","n":"Mozambique","p":"258"},{"c":"MM","n":"Myanmar","p":"95"},{"c":"NA","n":"Namibia","p":"264"},{"c":"NR","n":"Nauru","p":"674"},{"c":"NP","n":"Nepal","p":"977"},{"c":"BQ","n":"Bonaire, Sint Eustatius and Saba","p":"599"},{"c":"NL","n":"Netherlands","p":"31"},{"c":"NC","n":"New Caledonia","p":"687"},{"c":"NZ","n":"New Zealand","p":"64"},{"c":"NI","n":"Nicaragua","p":"505"},{"c":"NE","n":"Niger","p":"227"},{"c":"NG","n":"Nigeria","p":"234"},{"c":"NU","n":"Niue","p":"683"},{"c":"NF","n":"Norfolk Island","p":"672"},{"c":"MP","n":"Northern Mariana Islands","p":"+1-670"},{"c":"NO","n":"Norway","p":"47"},{"c":"OM","n":"Oman","p":"968"},{"c":"PK","n":"Pakistan","p":"92"},{"c":"PW","n":"Palau","p":"680"},{"c":"PS","n":"Palestinian Territory Occupied","p":"970"},{"c":"PA","n":"Panama","p":"507"},{"c":"PG","n":"Papua new Guinea","p":"675"},{"c":"PY","n":"Paraguay","p":"595"},{"c":"PE","n":"Peru","p":"51"},{"c":"PH","n":"Philippines","p":"63"},{"c":"PN","n":"Pitcairn Island","p":"870"},{"c":"PL","n":"Poland","p":"48"},{"c":"PT","n":"Portugal","p":"351"},{"c":"PR","n":"Puerto Rico","p":"+1-787 and 1-939"},{"c":"QA","n":"Qatar","p":"974"},{"c":"RE","n":"Reunion","p":"262"},{"c":"RO","n":"Romania","p":"40"},{"c":"RU","n":"Russia","p":"7"},{"c":"RW","n":"Rwanda","p":"250"},{"c":"SH","n":"Saint Helena","p":"290"},{"c":"KN","n":"Saint Kitts And Nevis","p":"+1-869"},{"c":"LC","n":"Saint Lucia","p":"+1-758"},{"c":"PM","n":"Saint Pierre and Miquelon","p":"508"},{"c":"VC","n":"Saint Vincent And The Grenadines","p":"+1-784"},{"c":"BL","n":"Saint-Barthelemy","p":"590"},{"c":"MF","n":"Saint-Martin (French part)","p":"590"},{"c":"WS","n":"Samoa","p":"685"},{"c":"SM","n":"San Marino","p":"378"},{"c":"ST","n":"Sao Tome and Principe","p":"239"},{"c":"SA","n":"Saudi Arabia","p":"966"},{"c":"SN","n":"Senegal","p":"221"},{"c":"RS","n":"Serbia","p":"381"},{"c":"SC","n":"Seychelles","p":"248"},{"c":"SL","n":"Sierra Leone","p":"232"},{"c":"SG","n":"Singapore","p":"65"},{"c":"SK","n":"Slovakia","p":"421"},{"c":"SI","n":"Slovenia","p":"386"},{"c":"SB","n":"Solomon Islands","p":"677"},{"c":"SO","n":"Somalia","p":"252"},{"c":"ZA","n":"South Africa","p":"27"},{"c":"GS","n":"South Georgia","p":"500"},{"c":"SS","n":"South Sudan","p":"211"},{"c":"ES","n":"Spain","p":"34"},{"c":"LK","n":"Sri Lanka","p":"94"},{"c":"SD","n":"Sudan","p":"249"},{"c":"SR","n":"Suriname","p":"597"},{"c":"SJ","n":"Svalbard And Jan Mayen Islands","p":"47"},{"c":"SZ","n":"Swaziland","p":"268"},{"c":"SE","n":"Sweden","p":"46"},{"c":"CH","n":"Switzerland","p":"41"},{"c":"SY","n":"Syria","p":"963"},{"c":"TW","n":"Taiwan","p":"886"},{"c":"TJ","n":"Tajikistan","p":"992"},{"c":"TZ","n":"Tanzania","p":"255"},{"c":"TH","n":"Thailand","p":"66"},{"c":"TG","n":"Togo","p":"228"},{"c":"TK","n":"Tokelau","p":"690"},{"c":"TO","n":"Tonga","p":"676"},{"c":"TT","n":"Trinidad And Tobago","p":"+1-868"},{"c":"TN","n":"Tunisia","p":"216"},{"c":"TR","n":"Turkey","p":"90"},{"c":"TM","n":"Turkmenistan","p":"993"},{"c":"TC","n":"Turks And Caicos Islands","p":"+1-649"},{"c":"TV","n":"Tuvalu","p":"688"},{"c":"UG","n":"Uganda","p":"256"},{"c":"UA","n":"Ukraine","p":"380"},{"c":"AE","n":"United Arab Emirates","p":"971"},{"c":"GB","n":"United Kingdom","p":"44"},{"c":"US","n":"United States","p":"1"},{"c":"UM","n":"United States Minor Outlying Islands","p":"1"},{"c":"UY","n":"Uruguay","p":"598"},{"c":"UZ","n":"Uzbekistan","p":"998"},{"c":"VU","n":"Vanuatu","p":"678"},{"c":"VA","n":"Vatican City State (Holy See)","p":"379"},{"c":"VE","n":"Venezuela","p":"58"},{"c":"VN","n":"Vietnam","p":"84"},{"c":"VG","n":"Virgin Islands (British)","p":"+1-284"},{"c":"VI","n":"Virgin Islands (US)","p":"+1-340"},{"c":"WF","n":"Wallis And Futuna Islands","p":"681"},{"c":"EH","n":"Western Sahara","p":"212"},{"c":"YE","n":"Yemen","p":"967"},{"c":"ZM","n":"Zambia","p":"260"},{"c":"ZW","n":"Zimbabwe","p":"263"},{"c":"XK","n":"Kosovo","p":"383"},{"c":"CW","n":"Curaçao","p":"599"},{"c":"SX","n":"Sint Maarten (Dutch part)","p":"1721"}];
  const stateCache = new Map();
  const cityCache = new Map();

  function fetchJson(url) {
    return fetch(url, { headers: { Accept: "application/json" } }).then((r) => {
      if (!r.ok) throw new Error("Failed to load location list");
      return r.json();
    });
  }

  async function loadStates(countryIso) {
    const key = String(countryIso || "").toUpperCase();
    if (!key) return [];
    if (stateCache.has(key)) return stateCache.get(key);
    const out = await fetchJson("/api/v1/geo/states?country=" + encodeURIComponent(key));
    const list = Array.isArray(out?.data?.states) ? out.data.states : [];
    stateCache.set(key, list);
    return list;
  }

  async function loadCities(countryIso, stateIso) {
    const cKey = String(countryIso || "").toUpperCase();
    const sKey = String(stateIso || "").toUpperCase();
    const cacheKey = cKey + "|" + sKey;
    if (!cKey) return [];
    if (cityCache.has(cacheKey)) return cityCache.get(cacheKey);
    const qs = sKey
      ? "country=" + encodeURIComponent(cKey) + "&state=" + encodeURIComponent(sKey)
      : "country=" + encodeURIComponent(cKey);
    const out = await fetchJson("/api/v1/geo/cities?" + qs);
    const list = Array.isArray(out?.data?.cities) ? out.data.cities : [];
    cityCache.set(cacheKey, list);
    return list;
  }

  function setOptions(sel, items, placeholder, extraOtherLabel) {
    if (!sel) return;
    sel.textContent = "";
    const defOpt = document.createElement("option");
    defOpt.value = "";
    defOpt.textContent = placeholder;
    sel.appendChild(defOpt);
    for (const item of items) {
      const opt = document.createElement("option");
      opt.value = item.value;
      opt.textContent = item.label;
      if (item.iso) opt.dataset.iso = item.iso;
      sel.appendChild(opt);
    }
    if (extraOtherLabel) {
      const otherOpt = document.createElement("option");
      otherOpt.value = "__OTHER__";
      otherOpt.textContent = extraOtherLabel;
      sel.appendChild(otherOpt);
    }
  }

  let activeRefs = null;

  function initSignupGeoPicker(opts) {
    const countrySel = document.getElementById(opts?.countrySelId || "regCountry");
    const provinceSel = document.getElementById(opts?.provinceSelId || "regProvince");
    const provinceCustom = document.getElementById(opts?.provinceCustomId || "regProvinceCustom");
    const citySel = document.getElementById(opts?.citySelId || "regCity");
    const cityCustom = document.getElementById(opts?.cityCustomId || "regCityCustom");
    if (!countrySel || !provinceSel || !citySel) return null;

    activeRefs = { countrySel, provinceSel, provinceCustom, citySel, cityCustom };

    const toggleCustom = (sel, customEl) => {
      if (!sel || !customEl) return;
      if (sel.value === "__OTHER__") {
        customEl.classList.remove("hidden");
      } else {
        customEl.classList.add("hidden");
        customEl.value = "";
      }
    };

    const populateInitialCountries = () => {
      setOptions(
        countrySel,
        WORLD_COUNTRIES.map((c) => ({
          value: c.n,
          label: c.p ? c.n + " (+" + String(c.p).replace(/^\+/, "") + ")" : c.n,
          iso: c.c
        })),
        "Select Country *",
        null
      );
      countrySel.value = "";
      setOptions(provinceSel, [], "Select State / Province *", "Other / Enter Manually...");
      provinceSel.value = "";
      setOptions(citySel, [], "Select City *", "Other / Enter Manually...");
      citySel.value = "";
      toggleCustom(provinceSel, provinceCustom);
      toggleCustom(citySel, cityCustom);
    };

    populateInitialCountries();

    const syncCities = async (countryIso, stateIso) => {
      if (!countryIso) {
        setOptions(citySel, [], "Select City *", "Other / Enter Manually...");
        toggleCustom(citySel, cityCustom);
        return;
      }
      setOptions(citySel, [], "Loading cities...", null);
      try {
        const cities = await loadCities(countryIso, stateIso);
        if (cities.length) {
          setOptions(
            citySel,
            cities.map((ct) => ({ value: ct.name, label: ct.name })),
            "Select City *",
            "Other / Enter Manually..."
          );
          citySel.value = "";
        } else {
          setOptions(citySel, [], "Enter City Manually", "Other / Enter Manually...");
          citySel.value = "__OTHER__";
        }
      } catch {
        setOptions(citySel, [], "Enter City Manually", "Other / Enter Manually...");
        citySel.value = "__OTHER__";
      }
      toggleCustom(citySel, cityCustom);
    };

    countrySel.addEventListener("change", async () => {
      const selectedOpt = countrySel.selectedOptions?.[0];
      const countryIso = selectedOpt?.dataset?.iso || "";
      if (!countryIso) {
        setOptions(provinceSel, [], "Select State / Province *", "Other / Enter Manually...");
        setOptions(citySel, [], "Select City *", "Other / Enter Manually...");
        toggleCustom(provinceSel, provinceCustom);
        toggleCustom(citySel, cityCustom);
        return;
      }

      setOptions(provinceSel, [], "Loading states / provinces...", null);
      setOptions(citySel, [], "Select City *", "Other / Enter Manually...");
      toggleCustom(provinceSel, provinceCustom);
      toggleCustom(citySel, cityCustom);

      try {
        const states = await loadStates(countryIso);
        if (states.length) {
          setOptions(
            provinceSel,
            states.map((s) => ({ value: s.name, label: s.name, iso: s.isoCode })),
            "Select State / Province *",
            "Other / Enter Manually..."
          );
          provinceSel.value = "";
        } else {
          setOptions(provinceSel, [], "Enter State / Province / Region", "Other / Enter Manually...");
          provinceSel.value = "__OTHER__";
          await syncCities(countryIso, "");
        }
      } catch {
        setOptions(provinceSel, [], "Enter State / Province / Region", "Other / Enter Manually...");
        provinceSel.value = "__OTHER__";
        await syncCities(countryIso, "");
      }
      toggleCustom(provinceSel, provinceCustom);
      if (typeof opts?.onChange === "function") opts.onChange(getSelection());
    });

    provinceSel.addEventListener("change", async () => {
      toggleCustom(provinceSel, provinceCustom);
      const countryIso = countrySel.selectedOptions?.[0]?.dataset?.iso || "";
      const stateOpt = provinceSel.selectedOptions?.[0];
      const stateIso = provinceSel.value === "__OTHER__" ? "" : (stateOpt?.dataset?.iso || "");
      await syncCities(countryIso, stateIso);
      if (typeof opts?.onChange === "function") opts.onChange(getSelection());
    });

    citySel.addEventListener("change", () => {
      toggleCustom(citySel, cityCustom);
      if (typeof opts?.onChange === "function") opts.onChange(getSelection());
    });

    return { getSelection };
  }

  function getSelection() {
    if (!activeRefs) return { country: "", country_iso: "", province: "", city: "" };
    const { countrySel, provinceSel, provinceCustom, citySel, cityCustom } = activeRefs;
    const country = (countrySel?.value || "").trim();
    const country_iso = (countrySel?.selectedOptions?.[0]?.dataset?.iso || "").trim();
    const rawProv = (provinceSel?.value || "").trim();
    const province = rawProv === "__OTHER__" ? (provinceCustom?.value || "").trim() : rawProv;
    const rawCity = (citySel?.value || "").trim();
    const city = rawCity === "__OTHER__" ? (cityCustom?.value || "").trim() : rawCity;
    return { country, country_iso, province, city };
  }

  window.TGIWorldGeo = {
    getCountries: () => WORLD_COUNTRIES,
    initSignupGeoPicker,
    getSelection
  };
})();
