<?php
if (isset($_SERVER['SCRIPT_FILENAME']) && @realpath((string) $_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    // Файл конфигурации не является эндпоинтом: прямой заход по HTTP закрыт.
    http_response_code(404);
    exit;
}
/**
 * Бобёр Кликер: Дикий Лес — единый конфиг баланса (ДЛ-01).
 *
 * Правило: в коде леса нет «магических чисел», только обращение к этому файлу.
 * Клиент получает нужную часть через forest/config (ДЛ-03), поэтому цифры не дублируются.
 * Все значения стартовые (см. WILD_FOREST_PLAN.md, раздел 8), подбираются в бете (ДЛ-39).
 */

return [
    'version' => 1,

    // ── Доступ ──────────────────────────────────────────────────────────
    // Права «Креатива» выдаются любому игроку из админки (раздел «Дикий Лес»), таблица forest_admins.
    // Жёсткого id владельца нет.
    'admin' => [
        'roles' => ['creative', 'moderator'], // creative: полёт и правка мира; moderator: жалобы, мут, лента аномалий
    ],

    // ── Бета ────────────────────────────────────────────────────────────
    'beta' => ['enabled' => true],

    // ── Мир ─────────────────────────────────────────────────────────────
    'world' => [
        'seed'            => 1337,        // менять нельзя после старта беты
        'chunk_size_m'    => 32,
        'cell_size_m'     => 4,
        'world_radius_m'  => 100000,      // край леса (непроходимый туман)
        'city_x'          => 0,
        'city_z'          => 0,
        'city_radius_m'   => 120,
        'spawn_min_m'     => 600,
        'spawn_max_m'     => 4000,
        'spawn_min_gap_m' => 150,         // до чужого спавна
        'spawn_attempts'  => 30,
        'tier_step_m'     => 500,
        'tier_max'        => 10,
        'zone_edge_m'     => 600,         // опушка < 600 <= чаща < 1500 <= глушь
        'zone_deep_m'     => 1500,
        'village_safe_m'  => 30,
        'village_protect_m' => 40,        // зона защиты вокруг деревни
        'clearing_radius_m' => 12,
    ],

    // ── Появление игрока (ДЛ-10) ────────────────────────────────────────
    'spawn' => [
        'core_min_m' => 800, 'core_max_m' => 2500, 'core_share' => 70, // 70% попыток в «золотой» зоне
        'wide_max_m' => 6000,                // расширенный диапазон после обычных попыток
        'ring_m' => 24,                      // вокруг точки только лес
        'flat_m' => 5, 'flat_relaxed_m' => 8, // допустимый перепад высот, м
        'attempts_wide' => 30, 'attempts_fallback' => 200,
        'pond_dist_m' => 20, 'pond_radius_m' => 5, 'pond_clear_m' => 8,
        'salts' => ['angle' => 9101, 'pick' => 9102, 'radius' => 9103, 'pond' => 9104],
        'start_hotbar' => ['axe'],
    ],

    // ── Время, сезоны ───────────────────────────────────────────────────
    'time' => [
        'game_day_seconds'  => 2880,      // 48 минут реального времени
        'tz'                => 'Asia/Omsk',
        'night_share'       => 0.35,
        'weather_bucket_s'  => 1200,      // 20 минут
        'season_growth'     => ['winter' => 0.3, 'spring' => 0.8, 'summer' => 1.0, 'autumn' => 0.8],
    ],

    // ── Бобёр ───────────────────────────────────────────────────────────
    'hero' => [
        'walk_speed'        => 3.2,
        'energy_base'       => 100,
        'energy_per_stamina_lvl' => 10,
        'stamina_max_lvl'   => 6,
        'cost_chop'         => 0.5,
        'cost_build_tap'    => 0.3,
        'cost_walk_per_m'   => 0.015,
        'regen_home_ps'     => 1.0,
        'regen_rest_ps'     => 0.1,
        'regen_sleep_ps'    => 0.2,       // сон в лесу: до wake_energy около 100 секунд (ДЛ-12)
        'energy_eps'        => 0.0001,
        'eat_pause_s'       => 5,         // пауза между приёмами еды
        'eat_anim_s'        => 3,         // длительность анимации еды на клиенте
        'home_radius_m'     => 6,         // рядом с домом: отдых 1.0 в секунду (ДЛ-17)
        'wake_energy'       => 20,
        'fish_energy'       => ['small' => 25, 'big' => 45],
        'pack_base_kg'      => 40,
        'pack_per_lvl_kg'   => 10,
        'pack_max_lvl'      => 8,
        'load_slowdown'     => 0.55,
        'load_exponent'     => 1.2,
        'road_bonus'        => [0, 0.10, 0.25, 0.45], // нет дороги, земля, камень, асфальт (ДЛ-08)
        'boots_bonus'       => 0.10,
        'move_slack'        => 1.35,      // допуск сервера на скорость: vMax × dt × slack + const (ДЛ-08)
        'move_const_m'      => 3.0,
        'start_coins'       => 50,
        'weights_kg'        => ['log_min' => 2, 'log_max' => 4, 'plank' => 3, 'ore' => 8, 'ingot' => 5, 'stone' => 10, 'boulder' => 10, 'fish' => 1, 'fish_small' => 1, 'fish_big' => 1, 'seed' => 0.1, 'seed_rare' => 0.1],
        'xp_base'           => 100,       // XP(l) = base * l^exp
        'xp_exp'            => 1.6,
        'level_max'         => 50,
    ],

    // ── Поляна: ящик-тайник и подвода скупщика (ДЛ-14), смещения от центра поляны, метры ──
    'village' => [
        'crate_offset'   => [3.5, -2.5],
        'buyer_offset'   => [-4.0, 3.0],
        'crate_reach_m'  => 4.5,          // сдать и взять можно не дальше (с допуском движения)
        'buyer_reach_m'  => 4.5,
        'max_move_qty'   => 500,          // за одно действие
    ],

    // ── Обучение: наставник Седой Дуб (ДЛ-15) ───────────────────────────
    'tutorial' => [
        'steps' => 12,                    // шагов обучения; tutorial_step = steps значит «пройдено или пропущено»
    ],

    // ── Рюкзак, подбор и бросание (ДЛ-13) ────────────────────────────────
    'pack' => [
        'pickup_r_m'      => 3.0,   // подобрать можно не дальше 3 м (раздел 7.2)
        'auto_pickup_r_m' => 1.5,   // автоподбор брёвен на клиенте
        'throw_dist_m'    => 1.2,   // брошенное ложится рядом с бобром
        'thrown_owner_s'  => 60,    // первые секунды брошенное видит только бросивший
        'max_throw_qty'   => 200,
        'max_player_drops' => 60,   // сколько брошенных стопок живёт у одного игрока
        'gc_limit'        => 200,   // сколько просроченных предметов убираем за раз
    ],

    // ── Деревья и рубка ─────────────────────────────────────────────────
    'trees' => [
        'hp_base'     => 8,
        'hp_tier_k'   => 0.30,
        'size_k'      => ['small' => 0.8, 'medium' => 1.0, 'large' => 1.5],
        'size_share'  => ['small' => 0.60, 'medium' => 0.30, 'large' => 0.10],
        'rare_chance' => 0.012, 'rare_tier_k' => 0.25, 'rare_cap' => 0.06,
        'treasure_chance' => 0.002,
        'seed_drop_chance' => 0.10,
        'density'     => ['conifer' => 0.62, 'broadleaf' => 0.55, 'birch' => 0.50, 'swamp' => 0.12, 'rocks' => 0.08, 'water' => 0.0],
        // порода => [H, брёвна мал/ср/бол, цена бревна, дни роста]
        'species' => [
            'spruce'     => ['h' => 1.0, 'logs' => [2, 3, 5],  'price' => 10,  'grow_days' => 4],
            'pine'       => ['h' => 0.9, 'logs' => [2, 3, 4],  'price' => 11,  'grow_days' => 4],
            'birch'      => ['h' => 0.7, 'logs' => [1, 2, 3],  'price' => 8,   'grow_days' => 3],
            'aspen'      => ['h' => 0.8, 'logs' => [2, 3, 4],  'price' => 8,   'grow_days' => 4],
            'maple'      => ['h' => 1.3, 'logs' => [2, 3, 4],  'price' => 14,  'grow_days' => 5],
            'oak'        => ['h' => 1.8, 'logs' => [3, 4, 6],  'price' => 22,  'grow_days' => 6],
            'black_alder'=> ['h' => 1.2, 'logs' => [2, 3, 3],  'price' => 40,  'grow_days' => 6],
            'gold_birch' => ['h' => 2.5, 'logs' => [2, 3, 4],  'price' => 90,  'grow_days' => 7],
            'ancient_cedar' => ['h' => 3.2, 'logs' => [4, 6, 8], 'price' => 80, 'grow_days' => 7],
            'iron_oak'   => ['h' => 4.5, 'logs' => [5, 7, 10], 'price' => 130, 'grow_days' => 7],
        ],
        'treasure_coins' => [50, 300],
        // уровень => [сила, монеты, слитки]
        'axe' => [
            1 => ['power' => 1.0, 'coins' => 0,     'ingots' => 0],
            2 => ['power' => 1.4, 'coins' => 400,   'ingots' => 0],
            3 => ['power' => 2.0, 'coins' => 1200,  'ingots' => 5],
            4 => ['power' => 2.8, 'coins' => 3500,  'ingots' => 15],
            5 => ['power' => 4.0, 'coins' => 9000,  'ingots' => 40],
            6 => ['power' => 5.6, 'coins' => 25000, 'ingots' => 100],
        ],
        'pickaxe_price' => 250,
        'rock_hp'   => ['boulder' => 6, 'ore' => 12],
        // Рубка (ДЛ-11)
        'chop' => [
            'min_window_k'      => 0.8,   // окно ударов по меткам клиента не короче (удары-1)/(6 в с) × k
            'hit_cap_k'         => 3,     // больше чем need × k + 10 ударов в одном действии не принимаем
            'gone_energy_k'     => 0.5,   // дерево уже срублено другим: теряем половину энергии (раздел 7.6)
            'drop_owner_s'      => 60,    // первые секунды выпавшее видит только срубивший
            'drop_ttl_s'        => 900,
            'drop_r_min_m'      => 1.0,
            'drop_r_max_m'      => 2.2,
            'clear_scan_chunks' => 2,     // поляны ищем в соседних чанках
            'state_radius_chunks' => 8,   // сколько чанков срубленного отдаём при входе (до ДЛ-21)
            'state_max'         => 3000,
            'strike_cut_reward' => 0.5,   // при 4+ страйках награда урезается (раздел 7.5)
            'salts' => ['treasure_pick' => 9201, 'treasure_amount' => 9202, 'drop_angle' => 9300, 'drop_radius' => 9400],
        ],
        // Выкорчёвывание пня киркой (#64): пень стоит навсегда, пока его не выкорчуют; зеркало shared/formulas.js UPROOT
        'uproot' => [
            'hits'          => [4, 6, 9],   // ударов киркой по размеру пня: малый, средний, большой
            'cost_hit'      => 0.4,         // энергия за удар
            'tool'          => 'pickaxe',   // инструмент должен быть в быстрых слотах
            'gone_energy_k' => 0.5,         // пень уже выкорчеван другим: теряем половину энергии
        ],
        // Находки в дереве-сокровище: вес => награда (монеты: диапазон treasure_coins; ore: самородки; seed: семя редкой породы)
        'treasure_loot' => [
            ['kind' => 'coins', 'weight' => 60],
            ['kind' => 'item', 'item' => 'ore', 'qty' => [1, 3], 'weight' => 25],
            ['kind' => 'seed_rare', 'qty' => [1, 1], 'weight' => 15],
        ],
    ],

    // ── Экономика ───────────────────────────────────────────────────────
    'economy' => [
        'prices' => [
            'log' => 10, 'plank' => 28, 'crate' => 110, 'barrel' => 230, 'table' => 520, 'chair' => 190,
            'ore' => 14, 'ingot' => 140, 'stone' => 18, 'asphalt_bag' => 60,
            'fish_small' => 18, 'fish_big' => 40,
        ],
        'recipes' => [
            'plank'  => ['in' => ['log' => 2],                  'sec' => 20, 'building' => 'sawmill'],
            'crate'  => ['in' => ['plank' => 3],                'sec' => 30, 'building' => 'workshop'],
            'barrel' => ['in' => ['plank' => 4, 'ingot' => 1],  'sec' => 40, 'building' => 'workshop'],
            'table'  => ['in' => ['plank' => 6, 'ingot' => 1],  'sec' => 60, 'building' => 'workshop'],
            'chair'  => ['in' => ['plank' => 2],                'sec' => 25, 'building' => 'workshop'],
            'ingot'  => ['in' => ['ore' => 3, 'log' => 2],      'sec' => 30, 'building' => 'smelter'],
            'stone'  => ['in' => ['boulder' => 4],              'sec' => 30, 'building' => 'quarry'],
        ],
        'demand_amp'        => 0.25,
        'saturation_floor'  => 0.30,
        'starter_buyer_ratio' => 0.60,    // скупщик на поляне (ДЛ-14)
        'starter_buyer_daily_cap' => 400,
        'starter_buyer_items' => ['log', 'fish_small', 'fish_big'],   // что берёт скупщик на поляне (ДЛ-14)
        'crate_capacity'    => 100,
    ],

    // ── Постройки: бревна/доски/слитки/монеты/тапы (ДЛ-16) ────────────────
    // r: радиус габарита, м (круг); h: высота модели, м; unlock: с какого уровня игрока постройка доступна;
    // max: сколько таких построек можно (по умолчанию одна). Ресурсы logs/planks/ingots = предметы log/plank/ingot.
    'buildings' => [
        'warehouse' => ['logs' => 30, 'planks' => 0,  'ingots' => 0,  'coins' => 0,    'taps' => 150, 'r' => 2.6, 'h' => 3.2, 'unlock' => 1, 'max' => 3, 'capacity' => 300, 'cap_mult' => 2, 'levels' => 3],
        'house'     => ['logs' => 40, 'planks' => 0,  'ingots' => 0,  'coins' => 0,    'taps' => 250, 'r' => 2.8, 'h' => 4.2, 'unlock' => 1, 'max' => 1, 'beds' => 2, 'beds_per_lvl' => 1, 'beds_max' => 6, 'levels' => 3],
        'garden'    => ['logs' => 15, 'planks' => 6,  'ingots' => 0,  'coins' => 0,    'taps' => 120, 'r' => 3.2, 'h' => 1.6, 'unlock' => 2, 'max' => 1, 'slots' => 6, 'slots_per_lvl' => 4, 'levels' => 3],
        'sawmill'   => ['logs' => 40, 'planks' => 0,  'ingots' => 4,  'coins' => 0,    'taps' => 300, 'r' => 3.0, 'h' => 3.6, 'unlock' => 3, 'max' => 1],
        'market'    => ['logs' => 20, 'planks' => 16, 'ingots' => 0,  'coins' => 0,    'taps' => 250, 'r' => 2.6, 'h' => 3.0, 'unlock' => 3, 'max' => 1, 'queue_places' => 3, 'levels' => 3],
        'workshop'  => ['logs' => 20, 'planks' => 20, 'ingots' => 6,  'coins' => 0,    'taps' => 400, 'r' => 2.8, 'h' => 3.8, 'unlock' => 4, 'max' => 1, 'levels' => 3],
        'quarry'    => ['logs' => 20, 'planks' => 20, 'ingots' => 6,  'coins' => 1500, 'taps' => 500, 'r' => 3.0, 'h' => 2.6, 'unlock' => 5, 'max' => 1],
        'smelter'   => ['logs' => 30, 'planks' => 20, 'ingots' => 8,  'coins' => 2500, 'taps' => 600, 'r' => 2.4, 'h' => 4.4, 'unlock' => 6, 'max' => 1],
        'forge'     => ['logs' => 20, 'planks' => 30, 'ingots' => 10, 'coins' => 3500, 'taps' => 700, 'r' => 2.4, 'h' => 4.0, 'unlock' => 8, 'max' => 1],
        // Улучшение уровня (ДЛ-17): цена и тапы за переход на уровень N. Стройка тапами, как и сама постройка.
        'upgrades' => [
            'warehouse' => [2 => ['logs' => 40, 'planks' => 10, 'ingots' => 0, 'coins' => 0,   'taps' => 120], 3 => ['logs' => 80, 'planks' => 30, 'ingots' => 4, 'coins' => 0,   'taps' => 220]],
            'house'     => [2 => ['logs' => 50, 'planks' => 20, 'ingots' => 0, 'coins' => 0,   'taps' => 200], 3 => ['logs' => 90, 'planks' => 40, 'ingots' => 4, 'coins' => 0,   'taps' => 320]],
            'market'    => [2 => ['logs' => 30, 'planks' => 24, 'ingots' => 0, 'coins' => 0,   'taps' => 180], 3 => ['logs' => 60, 'planks' => 48, 'ingots' => 4, 'coins' => 400, 'taps' => 300]],
            'garden'    => [2 => ['logs' => 30, 'planks' => 12, 'ingots' => 0, 'coins' => 0,   'taps' => 150], 3 => ['logs' => 60, 'planks' => 30, 'ingots' => 2, 'coins' => 0,   'taps' => 260]],
            'workshop'  => [2 => ['logs' => 30, 'planks' => 30, 'ingots' => 6, 'coins' => 300, 'taps' => 300], 3 => ['logs' => 60, 'planks' => 60, 'ingots' => 12, 'coins' => 900, 'taps' => 480]],
        ],
        'max_dist_from_village_m' => 60,   // центр постройки не дальше от центра поляны
        'min_dist_foreign_village_m' => 40, // и не ближе к центру чужой деревни
        'max_slope_deg'           => 12,
        'gap_m'                   => 0.4,   // зазор между габаритами построек и объектов поляны
        'tree_trunk_m'            => 0.6,   // радиус ствола при проверке «дерево в габарите»
        'max_total_base'          => 8,     // сколько построек всего: base + per_level × (уровень − 1), не больше max_total_cap
        'max_total_per_level'     => 1,
        'max_total_cap'           => 40,
        'stage_walls_at'          => 0.33,  // видимые стадии: фундамент, стены (с 33%), крыша (с 66%), готово (100%)
        'stage_roof_at'           => 0.66,
        'cancel_full_refund_until' => 0.20, // отмена до 20% прогресса: 100% ресурсов
        'cancel_partial_refund'    => 0.70, // после 20% и до готовности: 70%
        'demolish_refund'          => 0.50, // снос готовой постройки: 50%
        'tap_reach_m'              => 4.0,  // стройка тапами: не дальше 4 м от габарита постройки
        'tap_max_per_action'       => 120,  // ударов в одном действии
        'rot_step_deg'             => 15,
        'helper_build_ps'          => 0.4,
        'max_warehouses'           => 3,
        'state_radius_chunks'      => 4,    // каких построек (своих и чужих) касается состояние при входе
        'state_max'                => 120,
    ],

    // ── Сад (ДЛ-19): саженцы растут лениво, по 20-минутным корзинам времени ───────────────
    // Множитель роста = сезон × погода (погоду подключит ДЛ-28: wf_garden_weather_k сейчас даёт 1.0).
    'garden' => [
        'bucket_s'        => 1200,
        'season_k'        => ['winter' => 0.3, 'spring' => 0.8, 'summer' => 1.0, 'autumn' => 0.8],
        'dry_permille'    => ['winter' => 20, 'spring' => 30, 'summer' => 50, 'autumn' => 30],   // шанс засохнуть за реальные сутки, ‰
        'water_s'         => 86400,     // полив защищает от засыхания на сутки
        'water_cost'      => 0.3,       // энергия за полив
        'reach_extra_m'   => 4.5,       // дальше от края сада посадка и полив не принимаются
        'ring_r_extra_m'  => 1.6,       // места посадки стоят кольцом на этом расстоянии от края сада
        'ring_slots'      => 14,        // всего мест на кольце (максимум: slots + slots_per_lvl × (levels − 1))
        'max_catch_days'  => 21,        // дольше пересчитывать за один раз не нужно (рост максимум неделя)
        'salts'           => ['dry' => 9500],
        'plain_seeds'     => ['spruce', 'pine', 'birch', 'aspen', 'maple', 'oak'],
        'seed_price'      => 12,        // обычные семена в городе (ДЛ-23)
        'large_if_watered' => true,     // политое хотя бы раз дерево вырастает большим
    ],

    // ── Улучшения бобра ─────────────────────────────────────────────────
    'upgrades' => [
        'pack'    => [2 => 200, 3 => 500, 4 => 1100, 5 => 2200, 6 => 4000, 7 => 7000, 8 => 12000],
        'stamina' => [2 => 250, 3 => 600, 4 => 1300, 5 => 2800, 6 => 5500],
        'lamp'    => [1 => 150, 2 => 700, 3 => 2500, 4 => 8000],
        'lamp_ingots' => [3 => 2, 4 => 8],
        'lamp_bonus_m' => [1 => 12, 2 => 24, 3 => 40, 4 => 60],
        'boots_speed' => 0.10,
        'shop_axe_markup' => 1.5,
        // Снаряжение (ДЛ-18): покупается один раз в мастерской. coins и items (предмет => штук); эффект:
        // дождевик и тёплая одежда снимают штраф энергии от дождя и холода (применится с погодой в ДЛ-28), сапоги дают +10% скорости.
        'gear' => [
            'raincoat' => ['coins' => 350, 'items' => ['plank' => 4]],
            'warm'     => ['coins' => 600, 'items' => ['plank' => 6]],
            'boots'    => ['coins' => 450, 'items' => ['plank' => 4]],
        ],
        'pickaxe_items' => ['ingot' => 1],   // кирка: монеты trees.pickaxe_price и слиток
        'workshop_reach_m' => 4.0,           // покупка только рядом со своей готовой мастерской
    ],

    // ── Плотина ─────────────────────────────────────────────────────────
    'dam' => [
        'wear_per_min'      => 0.05,
        'level_wear_k'      => 0.12,
        'event_flood_k'     => 3.0,
        'warn_creak'        => 50,
        'warn_crack'        => 25,
        'offline_grace_h'   => 10,
        'loss_min'          => 0.25,
        'loss_max'          => 0.40,
        'flood_radius_m'    => 35,
        'drain_taps'        => 60,
        'drain_planks'      => 8,
        'repair_logs'       => ['gain' => 10, 'cost' => 10],
        'repair_planks'     => ['gain' => 12, 'cost' => 5],
        'repair_taps'       => 20,
        'after_breach_dur'  => 40,
        'patch_logs'        => 30,
        'upgrade' => [2 => ['logs' => 40, 'planks' => 20, 'ingots' => 0], 3 => ['logs' => 80, 'planks' => 40, 'ingots' => 10]],
    ],

    // ── Погода: шансы (на 100) по сезонам и множители ──────────────────
    'weather' => [
        'table' => [
            'summer' => ['clear' => 48, 'cloudy' => 22, 'rain' => 18, 'storm' => 7, 'fog' => 5, 'snow' => 0, 'blizzard' => 0],
            'autumn' => ['clear' => 28, 'cloudy' => 27, 'rain' => 28, 'storm' => 5, 'fog' => 12, 'snow' => 0, 'blizzard' => 0],
            'winter' => ['clear' => 25, 'cloudy' => 25, 'rain' => 0,  'storm' => 0, 'fog' => 8,  'snow' => 38, 'blizzard' => 4],
            'spring' => ['clear' => 35, 'cloudy' => 25, 'rain' => 28, 'storm' => 5, 'fog' => 7,  'snow' => 0, 'blizzard' => 0],
        ],
        // [износ плотины, видимость м, рост, расход энергии, звери]
        'mods' => [
            'clear'    => ['dam' => 1.0, 'vis' => 120, 'grow' => 1.0, 'energy' => 1.0,  'beasts' => 1.0],
            'cloudy'   => ['dam' => 1.0, 'vis' => 110, 'grow' => 1.0, 'energy' => 1.0,  'beasts' => 1.0],
            'rain'     => ['dam' => 2.5, 'vis' => 80,  'grow' => 1.2, 'energy' => 1.1,  'beasts' => 0.8],
            'storm'    => ['dam' => 4.0, 'vis' => 55,  'grow' => 1.2, 'energy' => 1.25, 'beasts' => 0.6],
            'fog'      => ['dam' => 1.0, 'vis' => 40,  'grow' => 1.0, 'energy' => 1.0,  'beasts' => 1.2],
            'snow'     => ['dam' => 1.2, 'vis' => 70,  'grow' => 0.3, 'energy' => 1.15, 'beasts' => 0.8],
            'blizzard' => ['dam' => 2.0, 'vis' => 35,  'grow' => 0.1, 'energy' => 1.3,  'beasts' => 0.5],
        ],
        'night_vis_m' => 18,
    ],

    // ── Торговля ────────────────────────────────────────────────────────
    'trade' => [
        'arrival_base_min'  => 6,
        'arrival_q_k'       => 0.5,
        'queue_max'         => 3,
        'wait_min'          => 5,
        'session_ttl_s'     => 120,
        'mood_k'            => 0.25,
        'buyers' => [
            'greedy'   => ['mult' => [0.90, 1.00], 'patience' => 3],
            'rich'     => ['mult' => 1.30, 'mult_logs' => 1.0, 'patience' => 5],
            'builder'  => ['mult' => 0.95, 'patience' => 4, 'qty' => [20, 40]],
            'reseller' => ['mult' => 1.20, 'patience' => 4, 'wander' => true],
        ],
        'phrases' => [
            'smile' => ['mood' => 0.15, 'mood_greedy' => 0.05],
            'press' => ['price_up' => 0.10, 'chance' => 0.5, 'mood' => -0.2],
            'yield' => ['mood' => 0.10],
        ],
        'fail_patience' => -1, 'fail_mood' => -0.1,
    ],

    // ── Помощники ───────────────────────────────────────────────────────
    'helpers' => [
        'speed_k'           => 0.4,
        'skill_range'       => [0.8, 1.4],
        'carry_kg'          => 30,
        'carry_range_kg'    => [20, 40],
        'wage_base'         => 150, 'wage_skill' => 600, 'wage_greed' => 150,
        'hire_accept_full'  => 1.0, 'hire_accept_min' => 0.8,
        'hire_tries_per_day'=> 3,
        'pay_period_days'   => 30,
        'pay_window_days'   => 3,
        'overdue_leave_days'=> 7,
        'wait_grace_days'   => 3, 'wait_mood' => -20,
        'lower_offer_min'   => 0.7, 'lower_mood' => -15,
        'night_courage'     => 0.6,
        'beast_courage'     => 0.5, 'beast_flee_min' => 10,
        'walk_penalty'      => 0.25,
        'max_helpers'       => 8,
        'pool_spare'        => 5,
        'offline_cap_h'     => 48,
        'auto_radius_m'     => 60, 'area_radius_max_m' => 80,
        'mood_low'          => 30,
    ],

    // ── Звери ───────────────────────────────────────────────────────────
    'beasts' => [
        'check_every_m'   => 120,
        'check_every_s'   => 60,
        'chance'          => ['fox' => 0.08, 'wolf' => 0.12, 'bear' => 0.05],
        'sleep_mult'      => 2.0,
        'fox'  => ['min_r' => 500,  'steal' => 0.25, 'scare_s' => 3],
        'wolf' => ['min_r' => 600,  'drop' => 0.50, 'energy' => -20, 'pickup_ttl_s' => 300],
        'bear' => ['min_r' => 1500, 'warn_m' => 40, 'attack_m' => 12, 'return_energy' => 10],
    ],

    // ── Шахта и портал в старый кликер (ДЛ-41) ─────────────────────────
    'mine' => [
        'total_rocks'      => 5000000,   // общий завал на весь мир
        'pick_durability'  => 500,       // ударов железной кирки
        'pick_ingots'      => 3,         // слитков на одну кирку
        'energy_per_hit'   => 0.2,
        'portal_permanent' => true,
        'rating_bonus_max' => 30,        // потолок бонуса к рейтингу
        'rating_bonus_k'   => 5,         // M = min(max, round(k * log10(1 + камней)))
    ],

    // ── Интерфейс ───────────────────────────────────────────────────────
    'ui' => [
        'hotbar_slots' => 6,
    ],

    // ── Рейтинг ─────────────────────────────────────────────────────────
    'rating' => [
        'weights'   => ['W' => 0.25, 'D' => 0.15, 'S' => 0.25, 'V' => 0.20, 'I' => 0.15],
        'wealth_ref' => 10000000, 'sold_ref' => 10000000, 'distance_ref_m' => 8000,
        'recalc_min_interval_s' => 300,
    ],

    // ── События (даты в приложении 14.2 плана) ──────────────────────────
    'events' => [
        'new_year'   => ['from' => '12-25', 'to' => '01-10', 'snow_share' => 0.60, 'demand_k' => 1.25],
        'maslenitsa' => ['demand_logs_k' => 1.5],
        'flood'      => ['from' => '04-01', 'to' => '04-21', 'dam_k' => 3.0, 'rain_bonus' => 10],
        'forest_day' => ['yield_k' => 1.5, 'upgrade_discount' => 0.30, 'days_around' => 3],
        'dark_night' => ['from' => '10-24', 'to' => '10-31', 'night_share' => 0.55, 'wolf_k' => 2.0],
    ],

    // ── Realtime-слой (РТ-02): подписанные токены и квитанции ───────────
    // Значения зеркалят realtime/lib/proto.js (LIMITS), совпадение проверяют векторы (tests/vectors/rt.json).
    'rt' => [
        'token_max_len'      => 4096,    // длина токена в символах
        'token_ttl_s'        => 600,     // срок жизни токена входа
        'token_refresh_s'    => 180,     // новый токен выдаётся, когда осталось меньше
        'max_age_s'          => 600,     // токен или квитанция старше этого отклоняются
        'skew_s'             => 60,      // из будущего больше чем на это отклоняются
        'evt_ttl_s'          => 120,     // срок жизни токена событий (РТ-07)
        'fanout_max_changes' => 16,      // изменений мира в одном fanout (РТ-07)
        'fanout_data_bytes'  => 1024,    // размер data одной записи fanout (JSON)
        'fanout_max_len'     => 4000,    // длина токена fanout: влезает в сообщение relay
        'receipts_per_sync'  => 5,       // квитанций в одном sync
        'receipt_data_bytes' => 1024,    // размер данных квитанции (JSON)
        'cp_interval_s'      => 10,      // чекпоинт позиции раз в столько секунд (РТ-03)
        'keep_receipts_s'    => 172800,  // сколько хранится rid (2 суток)
        'cleanup_chance'     => 20,      // чистка старых rid в среднем раз в N принятых квитанций
        'cleanup_batch'      => 200,     // сколько строк удаляет одна чистка
    ],

    // ── Защита и лимиты API ─────────────────────────────────────────────
    'limits' => [
        'max_taps_per_s'        => 6,
        'tap_bucket'            => 40,
        'rest_credit_cap_s'     => 120,   // сколько секунд между sync засчитывается восстановление энергии (офлайн не копится)
        'sync_min_interval_s'   => 3,
        'sync_active_ms'        => 8000,
        'sync_idle_ms'          => 15000,
        'sync_background_ms'    => 60000,
        'idle_after_s'          => 30,
        'max_actions_per_sync'  => 60,
        'max_body_bytes'        => 16384,
        'move_tolerance_k'      => 1.35,
        'move_tolerance_m'      => 3,
        'move_dt_cap_s'         => 120,   // дольше этого между sync позицию не «догоняем»
        'chop_reach_m'          => 3.5,
        'pickup_reach_m'        => 3.0,
        'strikes_window_s'      => 600,
        'strikes_soft'          => 3,
        'strikes_cut'           => 7,
        'strikes_block'         => 8,
        'block_seconds'         => 600,
        'presence_ttl_s'        => 120,
        'presence_radius_m'     => 150, 'presence_max' => 20,
        'presence_cell_m'       => 128,  // ячейка сетки интереса присутствия (ДЛ-20)
        'presence_villages_max' => 10,   // чужих деревень в одном near
        'presence_village_buildings_max' => 8, // построек на чужую деревню
        'presence_cleanup_chance' => 20, // чистка старых записей в среднем раз в N sync
        'villages_radius_m'     => 500,
        'changes_per_sync'      => 200,
        'chat_max_len'          => 300,
        'log_retention_days'    => 90,
    ],

    // ── Общий чат города (ДЛ-22) ────────────────────────────────────────
    // Сообщение проходит через PHP: фильтр, мут, лимиты, запись в forest_chat.
    // Длина берётся из limits.chat_max_len (300).
    'chat' => [
        'history'          => 60,    // сколько последних сообщений отдаём при первом заходе
        'messages_per_10s' => 3,     // не больше стольких сообщений за 10 секунд
        'messages_per_day' => 300,   // суточный лимит на игрока
        'reports_per_day'  => 10,    // жалоб в сутки на игрока
        'poll_ms'          => 5000,  // опрос новых сообщений, пока панель чата открыта
    ],

    // ── Обмен между игроками (ДЛ-22) ────────────────────────────────────
    // Сессия с двусторонним подтверждением: любая правка сбрасывает оба «готов».
    // Живое окно и двухфазное проведение через РТ — в РТ-06 (#72).
    'player_trade' => [
        'radius_m'       => 10.0,    // обмениваться можно не дальше 10 м
        'ttl_s'          => 120,     // сессия без действий протухает
        'reserve_ttl_s'  => 90,      // сколько вещи и монеты держатся в резерве (РТ-06)
        'sweep_batch'    => 3,       // сколько брошенных резервов освобождает одна уборка
        'sync_sweep_chance' => 50,   // уборка резервов из sync в среднем раз в N запросов
        'max_items'      => 8,       // разных предметов в одной стороне
        'max_item_qty'   => 500,     // штук одного предмета
        'max_coins'      => 100000,  // монет в одной стороне
        'trades_per_day' => 50,      // обменов в сутки на игрока
    ],
];
