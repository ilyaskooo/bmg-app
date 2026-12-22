// Complete Be My Guest menu imported from user-provided HTML
// Department mapping: kitchen | bar | hookah
// Allergens are structured and only shown to guests when verifiedByChef === true

const CATEGORIES = [
  { id: 'c0', name: 'Səhər yeməyi', department: 'kitchen', ageRestricted: false, order: 1 },
  { id: 'c1214', name: 'Şorbalar', department: 'kitchen', ageRestricted: false, order: 2 },
  { id: 'c2492', name: 'Qəlyanaltılar', department: 'kitchen', ageRestricted: false, order: 3 },
  { id: 'c3197', name: 'Pizza', department: 'kitchen', ageRestricted: false, order: 4 },
  { id: 'c5310', name: 'Salatlar', department: 'kitchen', ageRestricted: false, order: 5 },
  { id: 'c6886', name: 'Əsas yeməklər', department: 'kitchen', ageRestricted: false, order: 6 },
  { id: 'c8377', name: 'Xüsusi menyu', department: 'kitchen', ageRestricted: false, order: 7 },
  { id: 'c12116', name: 'Lunch', department: 'kitchen', ageRestricted: false, order: 8 },
  { id: 'c12319', name: 'Desert', department: 'kitchen', ageRestricted: false, order: 9 },
  { id: 'c13500', name: 'Qarnir', department: 'kitchen', ageRestricted: false, order: 10 },
  { id: 'c13838', name: 'Sərin İçkilər', department: 'bar', ageRestricted: false, order: 11 },
  { id: 'c21023', name: 'Qəhvələr', department: 'bar', ageRestricted: false, order: 12 },
  { id: 'c25201', name: 'Çaylar', department: 'bar', ageRestricted: false, order: 13 },
  { id: 'c25951', name: 'Qelyan', department: 'hookah', ageRestricted: true, order: 14 },
];

const IMG_BASE = 'https://img.postershop.me/6a6069c28928af0e78d4bf9e/';
const img = (file) => (file ? IMG_BASE + file : null);

// [categoryId, name, price, imageFile, allergens, verifiedByChef, techCard, pairingType]
const RAW_ITEMS = [
  // Səhər yeməyi (kitchen)
  ['c0', 'Səhər yeməyi seti 2 nəfərlik', 25.00, null, ['dairy', 'eggs', 'gluten'], true, 'Ağ pendir, labne, yağ, yumurta, bal, qatıq, tərəvəzlər, çörək', 'main'],
  ['c0', 'Səhər yeməyi seti 4 nəfərlik', 40.00, null, ['dairy', 'eggs', 'gluten'], true, 'Geniş səhər yeməyi seti 4 nəfərlik', 'main'],
  ['c0', 'Göbələkli omlet', 9.00, null, ['eggs', 'dairy'], true, '3 yumurta, təzə şampinyon, kərə yağı, göyərti', 'main'],
  ['c0', 'Göz yumurta', 4.00, null, ['eggs'], true, '2 yumurta, kərə yağı, duz', 'main'],
  ['c0', 'Kükü', 8.00, null, ['eggs', 'dairy'], true, 'Təzə göyərtilər, yumurta, kərə yağı', 'main'],
  ['c0', 'Pendirli omlet', 9.00, null, ['eggs', 'dairy'], true, '3 yumurta, pendir qarışığı, kərə yağı', 'main'],
  ['c0', 'Pomidor yumurta', 8.00, null, ['eggs'], true, 'Pomidor, yumurta, kərə yağı, istiot', 'main'],
  ['c0', 'Sadə omlet', 4.00, null, ['eggs', 'dairy'], true, '2 yumurta, süd, kərə yağı', 'main'],
  ['c0', 'Sucuklu yumurta', 10.00, null, ['eggs'], false, '', 'main'],
  ['c0', 'Əncirli qayğanag', 5.00, null, ['eggs', 'dairy'], false, '', 'main'],
  ['c0', 'Ağ pendir', 5.00, null, ['dairy'], true, 'Ağ pendir porsiya 120g', 'side'],
  ['c0', 'Labne pendir', 5.00, null, ['dairy'], true, 'Labne krem-pendir 100g', 'side'],
  ['c0', 'Yağ pendir', 8.00, null, ['dairy'], true, 'Kərə yağı və pendir seti', 'side'],
  ['c0', 'Qayğanaq', 5.00, null, ['eggs'], true, 'Yumurta qayğanaq 2 ədəd', 'main'],

  // Şorbalar (kitchen)
  ['c1214', 'Göbələk şorbası', 6.00, '659243d0-1f95-4b41-b41e-fc9b5fbb08a8-image.jpeg', ['dairy'], true, 'Şampinyon, qaymaq, soğan, kərə yağı, ədviyyatlar', 'starter'],
  ['c1214', 'Minestrone', 7.00, '1a8154e2-8e82-44a6-bd01-44ca2c513195-image.jpeg', ['celery'], true, 'Mövsüm tərəvəzləri, lobya, tomat bulyonu, göyərti', 'starter'],
  ['c1214', 'Tomat şorbası', 6.00, 'f5b5089c-fa02-4502-b471-fa6a56f16fa2-image.jpeg', ['dairy', 'gluten'], true, 'Pomidor, qaymaq, parmezan, kruton', 'starter'],
  ['c1214', 'Düşbərə', 8.00, 'e953fee9-6200-4a41-b07c-8efc99342e53-image.jpeg', ['gluten'], true, 'Quzu əti, nazik xəmir, bulyon, nanə, sirkə', 'starter'],
  ['c1214', 'Pumpkin Cream Soup', 6.00, 'f1ebcccc-21ff-4dc4-9238-d7de75a93dd5-image.jpeg', ['dairy'], true, 'Balqabaq, qaymaq, muskat qozu, balqabaq tumu', 'starter'],
  ['c1214', 'Ispanaq şorbası', 7.00, '81afc75c-862d-4945-8f3e-7075790511e1-image.png', ['dairy'], false, '', 'starter'],

  // Qəlyanaltılar (kitchen)
  ['c2492', 'Toyuq naggets Kartof fri ilə', 10.00, '521a3f1a-19e0-462b-a509-c2bcbf6605ae-image.png', ['gluten', 'eggs'], true, 'Toyuq filesi, panko, kartof fri, sous', 'starter'],
  ['c2492', 'Smash vegetable', 7.00, '08b83fa7-77da-4ffa-a66a-d6af877e0c64-image.png', [], true, 'Mövsüm tərəvəzləri, zeytun yağı, ədviyyatlar', 'starter'],
  ['c2492', 'Balsamic tomato', 6.00, '3a3d8fcb-790c-481a-98b5-c080f909e54a-image.png', [], true, 'Çerri pomidorları, balzamik sirkə, reyhan', 'starter'],

  // Pizza (kitchen)
  ['c3197', 'Barbekyu pizza', 13.00, '515e7dbd-f25f-4668-a77a-64711f8869b9-image.jpeg', ['gluten', 'dairy'], true, 'Xəmir, BBQ sousu, toyuq filesi, mozzarella, soğan', 'main'],
  ['c3197', 'Marqarita', 11.00, '2a98cda0-fa40-4d0a-b935-891c071d6ef5-image.jpeg', ['gluten', 'dairy'], true, 'Xəmir, tomat sousu, mozzarella, təzə reyhan', 'main'],
  ['c3197', 'Qarışıq pizza', 17.00, '0d90e58b-c7cb-4c8a-a504-a5a059148ec6-image.jpeg', ['gluten', 'dairy'], true, 'Xəmir, tomat sousu, mozzarella, salami, toyuq, göbələk, bibər, zeytun', 'main'],
  ['c3197', 'Salami pizza', 15.00, 'f6205bef-e84c-400d-9d9c-e6a05f5b7fee-image.jpeg', ['gluten', 'dairy'], true, 'Xəmir, tomat sousu, mozzarella, salami', 'main'],
  ['c3197', 'Sezar pizza', 15.00, '2b81b8ee-5ce4-4285-b7ad-b1f4d24559cc-image.jpeg', ['gluten', 'dairy', 'eggs'], true, 'Xəmir, sezar sousu, toyuq, aysberq, çerri, parmezan', 'main'],
  ['c3197', 'Pizza Focaccia', 9.00, '7ae441aa-01a1-4f4a-9641-b52998caa618-image.jpeg', ['gluten'], true, 'Xəmir, zeytun yağı, rozmarin, dəniz duzu', 'side'],
  ['c3197', 'Pizza Alfredo', 15.00, 'b14e2f82-5f39-463c-8fd4-feca4b25e403-image.jpeg', ['gluten', 'dairy'], true, 'Xəmir, qaymaqlı alfredo sousu, toyuq, göbələk, mozzarella', 'main'],
  ['c3197', 'Pizza Chicken Taste', 13.00, 'f3aae04a-414b-446e-ba24-2e717e309fca-image.jpeg', ['gluten', 'dairy'], true, 'Xəmir, toyuq, bibər, qarğıdalı, mozzarella', 'main'],
  ['c3197', 'Pizza Special', 18.00, '042477e4-727b-4298-bccd-be9358c8d09e-image.jpeg', ['gluten', 'dairy'], false, '', 'main'],
  ['c3197', 'Pizza six cheese', 16.00, '214b6395-87ce-4083-bae1-a90e647eee55-image.jpeg', ['gluten', 'dairy'], true, 'Xəmir, 6 növ pendir (mozzarella, parmezan, dorblu, çedder, qauda, feta)', 'main'],

  // Salatlar (kitchen)
  ['c5310', 'Albalı və pomidorlu salat', 10.00, '33e7e836-6f20-415d-b0d1-e395565354ff-image.jpeg', [], true, 'Pomidor, təzə/turş albalı, qırmızı soğan, reyhan', 'starter'],
  ['c5310', 'Çoban salatı', 6.00, 'cb9b513b-c047-4107-aa23-0e187c7b3b6b-image.jpeg', [], true, 'Pomidor, xiyar, göyərti, soğan, zeytun yağı', 'starter'],
  ['c5310', 'Krevetli Sezar salatı', 15.00, 'd5c53506-cf56-42e2-9f1a-c0ed4a492dfa-image.jpeg', ['shellfish', 'eggs', 'dairy', 'gluten'], true, 'Krevet, aysberq, çerri, kruton, parmezan, sezar sousu', 'starter'],
  ['c5310', 'Toyuqlu Sezar salatı', 13.00, '4878bfbb-9cfa-4bdb-98ee-4d9f4e88702f-image.jpeg', ['eggs', 'dairy', 'gluten'], true, 'Toyuq filesi, aysberq, çerri, kruton, parmezan, sezar sousu', 'starter'],
  ['c5310', 'Xırt-xırt salatı', 10.00, '31bee3d6-d589-471d-8691-6fed9b58d43c-image.jpeg', ['gluten', 'sesame'], false, '', 'starter'],
  ['c5310', 'Xüsusi yunan salatı', 12.00, '5f720929-9ced-4053-90f8-300eb90a1eac-image.jpeg', ['dairy'], true, 'Pomidor, xiyar, bibər, zeytun, feta pendiri, zeytun yağı', 'starter'],
  ['c5310', 'Qozlu tərəvəzli salat', 10.00, 'b07d273f-5ba5-4495-8edf-45bcfab5b569-image.jpeg', ['nuts'], true, 'Təzə tərəvəzlər, qoz ləpəsi, zeytun yağı, narşərab', 'starter'],

  // Əsas yeməklər (kitchen)
  ['c6886', 'Dumanlı steak', 18.00, '2f4cff43-a85c-472e-a58f-2720a8e69742-image.jpeg', ['dairy'], true, 'Dana əti steyk, kərə yağı, rozmarin, duman ədviyyatı', 'main'],
  ['c6886', 'Fettuccine dana əti ilə', 16.00, '501a8fd7-ff00-42c2-ae85-90a5def24001-image.jpeg', ['gluten', 'dairy', 'eggs'], true, 'Fettuccine pasta, dana əti, qaymaq, parmezan', 'main'],
  ['c6886', 'Göbələk sousu və qaymaqlı toyuq filesi', 17.00, '9d1563af-ef63-413f-966b-b5460d8328ff-image.jpeg', ['dairy'], true, 'Toyuq filesi, şampinyon, qaymaq, ədviyyatlar', 'main'],
  ['c6886', 'Pestolu toyuqlu fettuccine', 14.00, '0909c2c0-2b07-40f3-9894-e1cab800f5d8-image.jpeg', ['gluten', 'dairy', 'nuts', 'eggs'], true, 'Fettuccine, toyuq filesi, pesto sousu (qoz/fıstıq), parmezan', 'main'],
  ['c6886', 'Pollo Parmigiana', 17.00, 'a1150159-b8f0-46e1-8419-3251662c226f-image.jpeg', ['gluten', 'dairy', 'eggs'], true, 'Toyuq filesi, panirovka, tomat sousu, parmezan, mozzarella', 'main'],
  ['c6886', 'Sobada bişmiş dana əti', 19.00, 'ec8a19ce-3904-45e9-93fc-db081aafd01c-image.jpeg', [], true, 'Sobada yavaş bişmiş dana əti, ədviyyatlar', 'main'],
  ['c6886', 'Toyuq steak', 15.00, null, [], false, '', 'main'],

  // Xüsusi menyu (kitchen)
  ['c8377', 'Be My Burger dana əti ilə', 15.00, '48f9d768-f306-4cd4-bb68-0f420439c1f1-image.jpeg', ['gluten', 'dairy', 'sesame'], true, 'Brioş çörəyi, dana əti kotleti, çedder, sous, tərəvəzlər', 'main'],
  ['c8377', 'Be My Burger toyuq əti ilə', 13.00, '9d594f2b-62d3-4e0e-8933-7607d9c8b7d5-image.jpeg', ['gluten', 'dairy', 'sesame'], true, 'Brioş çörəyi, toyuq kotleti, çedder, sous, tərəvəzlər', 'main'],
  ['c8377', 'Club sandwich', 14.00, '08682004-6660-463e-9c7e-e9cf0e09b467-image.jpeg', ['gluten', 'dairy', 'eggs'], true, 'Tost çörəyi, toyuq, yumurta, pendir, pomidor, kahı, fri', 'main'],
  ['c8377', 'Hamburger toyug əti ilə', 13.00, '0fd83e1d-9e4c-4ee4-b1f8-b749bcbd1fb0-image.jpeg', ['gluten', 'sesame'], true, 'Burger çörəyi, toyuq kotleti, tərəvəzlər, sous', 'main'],
  ['c8377', 'Hamburqer dana əti ilə', 15.00, '75083bd0-b461-47c5-98d5-8a3e4520f186-image.jpeg', ['gluten', 'sesame'], true, 'Burger çörəyi, dana əti kotleti, tərəvəzlər, sous', 'main'],
  ['c8377', 'Sezar roll', 12.00, 'df6c5262-ea24-4642-9d6b-197cf82793a6-image.jpeg', ['gluten', 'dairy', 'eggs'], true, 'Lavaş, toyuq, aysberq, çerri, parmezan, sezar sousu', 'main'],
  ['c8377', 'Hot Dog Classic', 10.00, '7b28b6e5-c9e4-43ec-8d8d-3791fb38ada9-image.jpeg', ['gluten', 'mustard'], true, 'Çörək, sosis, xardal, ketçup, xırt-xırt soğan', 'main'],
  ['c8377', 'Hot Dog Göbələkli', 11.00, '2f84e5ae-fcee-4252-8e1a-242f14d1c37f-image.jpeg', ['gluten', 'dairy'], true, 'Çörək, sosis, göbələk, pendir sousu', 'main'],
  ['c8377', 'Casserole Special', 16.00, '2db54487-6924-4ed5-b949-83cdac9d538e-image.jpeg', ['dairy'], false, '', 'main'],
  ['c8377', 'Casserole Toyuq-Göbələk', 12.00, 'dba82291-4d97-4c22-8af7-ab4ea7321e5c-image.jpeg', ['dairy'], true, 'Toyuq filesi, şampinyon, qaymaq, əridilmiş pendir', 'main'],
  ['c8377', 'Casserole Salami', 15.00, '28c201c4-a8c9-4289-88fc-903f4b0c6b83-image.jpeg', ['dairy'], true, 'Salami, tərəvəzlər, qaymaq, pendir', 'main'],
  ['c8377', 'Narma plov', 16.00, '07e5cb78-77e6-4484-aab9-aa6a11716194-image.jpeg', ['dairy'], true, 'Uzun düyü, quzu/dana əti, nar, şabalıd, zəfəran, kərə yağı', 'main'],
  ['c8377', 'Övriştə şir zəncəfil plov', 15.00, null, [], false, '', 'main'],
  ['c8377', 'Quesadilia', 13.00, 'c47dd5fa-4750-40ac-99c7-839a665a5ca4-image.jpeg', ['gluten', 'dairy'], true, 'Tortilla, toyuq, bibər, çedder, mozzarella', 'main'],
  ['c8377', 'Camarones A La Mexicana', 18.00, '77f2bb1a-58a1-483a-a740-e2d4104d866d-image.jpeg', ['shellfish'], true, 'Krevetlər, tomat sousu, bibər, sarımsaq, ədviyyatlar', 'main'],
  ['c8377', 'Xəngəl yarpaq', 15.00, 'ead23c32-4cf3-467a-878d-663ca97b2636-image.jpeg', ['gluten', 'dairy'], true, 'Yarpaq xəngəl, qiymə, qızardılmış soğan, qatıq', 'main'],
  ['c8377', 'Quesadilla cheese', 13.00, null, ['gluten', 'dairy'], true, 'Tortilla, pendir qarışığı', 'main'],
  ['c8377', 'Kiyev kotlet', 16.00, 'be3b466a-3a91-478a-8b26-4a6e1dac843d-image.png', ['gluten', 'dairy', 'eggs'], true, 'Toyuq filesi, kərə yağı, şüyüd, panirovka', 'main'],
  ['c8377', 'Köfte', 18.00, null, [], false, '', 'main'],

  // Lunch (kitchen)
  ['c12116', 'Lunch Extra', 11.00, null, [], false, '', 'main'],
  ['c12116', 'Lunch', 13.50, null, [], false, '', 'main'],

  // Desert (kitchen)
  ['c12319', 'Çiyələk mürəbbəsi', 6.00, '42e36761-26bc-416d-ab6d-018a4774a17c-image.jpeg', [], true, 'Ev üsulu çiyələk mürəbbəsi', 'dessert'],
  ['c12319', 'Çərəzlər', 10.00, null, ['nuts'], true, 'Qovrulmuş qoz, fındıq, badam, kişmiş', 'dessert'],
  ['c12319', 'Gilas mürəbbəsi', 6.00, '490449c4-e8f2-4493-bd1b-3f0252beaf9a-image.jpeg', [], true, 'Ev üsulu ağ gilas mürəbbəsi', 'dessert'],
  ['c12319', 'Limon', 2.00, '4431679e-7923-4db0-b31b-82ecccc92785-image.jpeg', [], true, 'Dilimlənmiş təzə limon', 'side'],
  ['c12319', 'Cheesecake', 10.00, '2bf84ca6-7860-4399-b32b-9693b5ec3bcc-image.jpeg', ['dairy', 'gluten', 'eggs'], true, 'Krem-pendir, peçenye əsası, yumurta, vanil', 'dessert'],
  ['c12319', 'Apple pai', 10.00, null, ['gluten', 'dairy', 'eggs'], false, '', 'dessert'],
  ['c12319', 'Qozlu bananli keks', 10.00, null, ['gluten', 'nuts', 'eggs', 'dairy'], true, 'Banan, qoz ləpəsi, un, yumurta, kərə yağı', 'dessert'],
  ['c12319', 'Medovik', 10.00, null, ['gluten', 'dairy', 'eggs'], true, 'Bal qatları, xama kremi', 'dessert'],

  // Qarnir (kitchen)
  ['c13500', 'Ev sayağı kartof', 5.00, '9ef95235-3bf3-4e3d-b6ff-271ba6ace610-image.jpeg', [], true, 'Qızardılmış ev sayağı kartof, sarımsaq, göyərti', 'side'],
  ['c13500', 'Kartof Fri', 5.00, null, [], true, 'Xırt-xırt kartof fri', 'side'],

  // Sərin İçkilər (bar)
  ['c13838', 'Meyvə şirəsi', 6.00, null, [], true, 'Mövsümi meyvə şirəsi 250ml', 'drink'],
  ['c13838', 'Apple kivi', 11.00, 'aa7eec8e-b760-4e84-9636-81b9bdb8d092-image.png', [], true, 'Alma, kivi, sirop, qazlı su, buz', 'drink'],
  ['c13838', 'Çiyələkli Marakuya', 9.00, 'b6f0f6bf-32dd-4a6a-a8ba-703061f750d7-image.png', [], true, 'Çiyələk püresi, marakuya, laym, buz', 'drink'],
  ['c13838', 'Çiyələkli moxito', 9.00, '6db03302-f5f7-4d3d-9091-ad3cab2f398b-image.png', [], true, 'Çiyələk, nanə, laym, soda, buz', 'drink'],
  ['c13838', 'Coca-Cola 0.33', 5.00, '86006ebb-dbd9-455f-81f7-1001272f7a91-image.png', [], true, 'Coca-Cola bankası 0.33L', 'drink'],
  ['c13838', 'Cola zero', 5.00, '68f314da-95b9-496d-b875-81158b51320d-image.png', [], true, 'Coca-Cola Zero 0.33L', 'drink'],
  ['c13838', 'Fanta 0.33', 5.00, 'e64203c3-d674-4e3f-be9f-0d25d1692d5d-image.png', [], true, 'Fanta 0.33L', 'drink'],
  ['c13838', 'Giləmeyvəli Limonad', 9.00, '90a2b418-1d93-48ac-a27e-1125af5531f2-image.jpeg', [], true, 'Qarışıq giləmeyvə, limon, soda, buz', 'drink'],
  ['c13838', 'Limon Fresh', 5.00, '4a357c06-512a-4dd8-beff-cc7695a219e2-image.png', [], true, 'Təzə sıxılmış limon şirəsi, su, şəkər siropu', 'drink'],
  ['c13838', 'Manqo Marakuya', 9.00, '27a874d4-f61c-429a-b841-91ef87a55b89-image.jpeg', [], true, 'Manqo püresi, marakuya, soda, buz', 'drink'],
  ['c13838', 'Manqo Orange Moxito', 11.00, '7c41a51e-e34c-434b-a0c9-192aa55aae17-image.png', [], true, 'Manqo, portağal, nanə, laym, soda', 'drink'],
  ['c13838', 'Manqo Portağal', 9.00, '2ba3f047-9d52-410a-a7be-65dbe78545b1-image.png', [], true, 'Manqo, portağal şirəsi, buz', 'drink'],
  ['c13838', 'Moxito', 9.00, 'ae25b70a-d1ab-4ab1-b859-b1535f9da4ce-image.png', [], true, 'Klassik nanə, laym, soda, buz', 'drink'],
  ['c13838', 'Moxito marakuya', 9.00, '03b4d689-a2b8-4f6f-89b5-3364ffee88e0-image.png', [], true, 'Marakuya, nanə, laym, soda, buz', 'drink'],
  ['c13838', 'Portağal meyvə şirəsi', 6.00, 'a7185bf4-a005-417a-8611-e812124ade49-image.jpeg', [], true, 'Portağal şirəsi 250ml', 'drink'],
  ['c13838', 'Red Orange', 10.00, 'dc843599-8a9d-4379-b166-c8832ce5e745-image.png', [], true, 'Qırmızı portağal, qazlı su, buz', 'drink'],
  ['c13838', 'Sprite 0.33', 5.00, '5eeab369-7dfa-48ec-9957-bdd6cf3ac960-image.png', [], true, 'Sprite 0.33L', 'drink'],
  ['c13838', 'Tərxun Limonad', 9.00, '9e04255a-1d40-4abe-84e5-e28f1d60cbea-image.png', [], true, 'Tərxun siropu, limon, soda, buz', 'drink'],
  ['c13838', 'Bubblegum lemonade', 9.00, 'ab453383-ad8f-4a6e-abff-fb21b4a357c5-image.jpeg', [], true, 'Bubblegum siropu, limon, soda, buz', 'drink'],
  ['c13838', 'Qrafin böyuk limonad', 25.00, null, [], true, 'Limonad qrafin 1.5L', 'drink'],
  ['c13838', 'Ice tea', 7.00, 'b17b7691-6c7e-4745-a54e-8f8bd70e1f4a-image.jpeg', [], true, 'Soyuq çay, limon, buz', 'drink'],
  ['c13838', 'Sirab qazsız 0.5', 4.00, null, [], true, 'Sirab mineral su qazsız 0.5L', 'drink'],
  ['c13838', 'Sirab qazlı 0.5', 4.00, null, [], true, 'Sirab mineral su qazlı 0.5L', 'drink'],
  ['c13838', 'Kivi manqo', 11.00, 'd9c41a98-5dbc-494d-84a1-67cd7ede7306-image.png', [], true, 'Kivi, manqo püresi, buz', 'drink'],
  ['c13838', 'Armud və darçın', 11.00, '6820c8d8-3100-4a29-95d0-37c927fe012a-image.png', [], true, 'Armud püresi, darçın, soda, buz', 'drink'],
  ['c13838', 'Red Moxito', 10.00, '49a287c8-3481-417e-82c9-3db18c37804e-image.png', [], true, 'Giləmeyvə, nanə, laym, soda', 'drink'],
  ['c13838', 'Red Berry', 12.00, null, [], false, '', 'drink'],
  ['c13838', 'Blue qranat', 12.00, '9ea0f406-4dfa-411a-aa44-5afda10eec76-image.png', [], true, 'Blue curacao (alkoqolsuz), nar, buz', 'drink'],
  ['c13838', 'Dark manqo', 11.00, '82f0a6dc-22f4-409e-b44f-51d5c9932b19-image.png', [], true, 'Manqo, böyürtkən, soda, buz', 'drink'],
  ['c13838', 'Karambola', 11.00, '48ce0e03-f8bb-4d17-bf57-278b01a11097-image.png', [], true, 'Karambola, laym, soda, buz', 'drink'],
  ['c13838', 'Pineapple', 12.00, 'fcedb67e-e29b-4fd7-b6b9-bf98f65ef5ce-image.png', [], true, 'Ananas şirəsi, limon, buz', 'drink'],
  ['c13838', 'Rose apple', 11.00, 'aa7ee407-658b-4481-a413-89910797f6cc-image.png', [], true, 'Alma, qızılgül siropu, soda', 'drink'],
  ['c13838', 'Dark Berry', 10.00, '045d3df4-735e-4195-8774-909f5e6b3245-image.png', [], true, 'Tünd giləmeyvələr, soda, buz', 'drink'],
  ['c13838', 'Cola bokal', 3.00, '1e272ca2-c934-4cc5-a45e-0ff29007fcf3-image.png', [], true, 'Coca-Cola bokal 250ml', 'drink'],
  ['c13838', 'Fanta bokal', 3.00, '2ae65a09-981b-4190-a88d-df7d7534a039-image.png', [], true, 'Fanta bokal 250ml', 'drink'],
  ['c13838', 'Sprite bokal', 3.00, '48b47b86-4580-471b-a669-e7132d569a3a-image.png', [], true, 'Sprite bokal 250ml', 'drink'],
  ['c13838', 'Red bull', 8.00, null, [], true, 'Red Bull enerji içkisi 250ml', 'drink'],
  ['c13838', 'Pepsi bokal', 3.00, null, [], true, 'Pepsi bokal 250ml', 'drink'],
  ['c13838', 'Coca zero bokal', 3.00, null, [], true, 'Coca-Cola Zero bokal 250ml', 'drink'],
  ['c13838', 'Badamli bokal', 2.00, null, [], true, 'Badamlı su bokal', 'drink'],
  ['c13838', 'Meyvə şirəsi bokal', 3.00, null, [], true, 'Meyvə şirəsi bokal 250ml', 'drink'],

  // Qəhvələr (bar)
  ['c21023', 'Americano', 7.00, '44063dea-d856-4afc-b3d5-b09b74c7a2da-image.jpeg', [], true, 'Espresso + isti su', 'drink'],
  ['c21023', 'Cappuccino', 8.00, '7868b9c3-9e95-487a-b202-ec3233f8f95b-image.jpeg', ['dairy'], true, 'Espresso, süd, süd köpüyü', 'drink'],
  ['c21023', 'Espresso', 6.00, 'cec5af79-d77c-4452-8c84-a3f8ec4e885a-image.png', [], true, 'Single shot espresso 30ml', 'drink'],
  ['c21023', 'Espresso double', 7.00, '56da4821-2c1f-4c9a-9121-2e472330db9e-image.png', [], true, 'Double shot espresso 60ml', 'drink'],
  ['c21023', 'Flat white', 8.00, '16ca5ef4-3499-4d5a-969b-d83f165e9a64-image.png', ['dairy'], true, 'Double espresso, mikro-köpük süd', 'drink'],
  ['c21023', 'İce Cappuccino', 8.50, '13c0406e-637a-4117-9df3-f15c794999b0-image.png', ['dairy'], true, 'Espresso, soyuq süd, buz, köpük', 'drink'],
  ['c21023', 'Ice Latte', 8.50, '916512a3-0dda-4548-b25e-ff8e7782cc9e-image.png', ['dairy'], true, 'Espresso, soyuq süd, buz', 'drink'],
  ['c21023', 'Ice Mocha', 9.50, 'c8d84333-aad5-4a15-b108-94956636d6f0-image.png', ['dairy'], true, 'Espresso, şokolad siropu, soyuq süd, buz', 'drink'],
  ['c21023', 'Ice Raf', 9.50, '4ee847f8-6a54-41d6-809f-b2f9c78d9d8f-image.png', ['dairy'], true, 'Espresso, qaymaq, vanil, buz', 'drink'],
  ['c21023', 'Latte', 8.00, '911fbcbc-c77b-4baa-9ade-9e09bed4c69d-image.png', ['dairy'], true, 'Espresso, isti süd', 'drink'],
  ['c21023', 'Mocha', 9.00, '1b8d3b45-1c05-4804-8552-d2a32d47a879-image.png', ['dairy'], true, 'Espresso, şokolad, isti süd', 'drink'],
  ['c21023', 'Raf', 9.00, 'cede8539-153d-4b05-a9a4-d42bb56f2714-image.png', ['dairy'], true, 'Espresso, qaymaq, vanil şəkəri', 'drink'],
  ['c21023', 'Latte macchiato', 8.00, '2f0b8af9-7f5b-4ff5-a27b-6aca75da9800-image.png', ['dairy'], true, 'Laylı isti süd və espresso', 'drink'],
  ['c21023', 'Hario V60', 12.00, 'be1557bc-3523-42f0-a473-3c4e867fb71d-image.jpeg', [], true, 'Alternativ dəmləmə V60 filter qəhvə', 'drink'],
  ['c21023', 'Ice hario V60', 13.00, '29cd9d9f-150e-4f30-9607-ec0c4d5940b2-image.jpeg', [], true, 'Soyuq V60 filter qəhvə', 'drink'],
  ['c21023', 'Airocano', 8.00, 'ddde5525-0318-44b4-8b1f-c94a10bc329e-image.png', [], true, 'Soyuq amerikan köpüklü qəhvə', 'drink'],
  ['c21023', 'Lungo', 8.00, 'f06514b8-a913-41f6-8bd3-c46b3935a6f1-image.png', [], true, 'Uzun espresso ekstraksiyası', 'drink'],
  ['c21023', 'Afaqato', 11.00, 'ba0ceaff-978a-402f-bf27-7bafc1910f9a-image.png', ['dairy'], true, 'Vanil dondurması və isti espresso', 'dessert'],
  ['c21023', 'Bumble cofe', 9.00, 'c140ef10-b61f-449d-a68d-b2c30b6dbb5d-image.png', [], true, 'Portağal şirəsi, karamel siropu, espresso, buz', 'drink'],
  ['c21023', 'Vienna Coffe', 11.00, 'dcabfa2e-5cc9-4878-a654-7bc073593de6-image.png', ['dairy'], true, 'Espresso və çırpılmış qaymaq', 'drink'],
  ['c21023', 'Cortado', 7.00, '086d3c2d-7f47-45a2-afba-6fb4f2e686ac-image.png', ['dairy'], true, 'Espresso və bərabər miqdarda isti süd', 'drink'],

  // Çaylar (bar)
  ['c25201', 'Berqamotlu qara çay', 15.00, 'd2296cf3-32f4-456c-a569-0dec56ca099b-image.jpeg', [], true, 'Çaynikdə berqamotlu qara çay', 'drink'],
  ['c25201', 'Çay (fincan)', 3.00, null, [], true, 'Fincan qara çay', 'drink'],
  ['c25201', 'Sakitləşdirici çay', 15.00, null, [], true, 'Bitki çayı (çobanyastığı, nanə, melissa)', 'drink'],
  ['c25201', 'Yaşıl çay', 10.00, null, [], true, 'Çaynikdə yaşıl çay', 'drink'],
  ['c25201', 'Çay', 8.00, null, [], true, 'Klassik qara çaynik çayı', 'drink'],
  ['c25201', 'Qış çayı', 12.00, null, [], true, 'Portağal, darçın, zəncəfil, bal', 'drink'],
  ['c25201', 'Be My Winter Tea', 12.00, null, [], true, 'Xüsusi qış çay qarışığı', 'drink'],

  // Qelyan (hookah)
  ['c25951', 'Qəlyan premium', 30.00, null, [], true, 'Premium tütün qarışığı, seçimli dad və sərtlik', 'hookah'],
];

function buildInitialMenu() {
  const verifiedDate = '2026-12-20T10:00:00.000Z';
  const catMap = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
  return RAW_ITEMS.map((row, idx) => {
    const [categoryId, name, price, file, allergens, verifiedByChef, techCard, pairingType] = row;
    const cat = catMap[categoryId];
    return {
      id: `m-${idx + 1}`,
      categoryId,
      categoryName: cat.name,
      department: cat.department,
      ageRestricted: cat.ageRestricted,
      name,
      price,
      image: img(file),
      version: 1,
      techCard: techCard || '',
      techCardUpdatedAt: techCard ? verifiedDate : null,
      allergens: allergens || [],
      verifiedByChef: Boolean(verifiedByChef),
      verifiedAt: verifiedByChef ? verifiedDate : null,
      verifiedBy: verifiedByChef ? 'Шеф-повар (Эмин)' : null,
      stopList: false,
      stopListReason: '',
      stopListUpdatedAt: null,
      pairingType: pairingType || 'other',
      source: 'pos', // Q-01 default: synced from POS
      active: true,
    };
  });
}

module.exports = { CATEGORIES, buildInitialMenu };
