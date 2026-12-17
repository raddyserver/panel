import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

export type Locale = 'ru' | 'en';

const STORAGE_KEY = 'raddy_lang';

const ru = {
  // Common
  'common.loading': 'Загрузка...',
  'common.close': 'Закрыть',
  'common.cancel': 'Отмена',
  'common.confirm': 'Подтвердить',
  'common.save': 'Сохранить',
  'common.delete': 'Удалить',
  'common.add': 'Добавить',
  'common.edit': 'Изм.',
  'common.copy': 'Копировать',
  'common.copied': 'Скопировано',
  'common.done': 'Готово',
  'common.back': 'Назад',
  'common.all': 'Все',
  'common.settings': 'Настройки',
  'common.snippet': 'Фрагмент',
  'common.notFound': 'Не найдено',
  'common.nothingFound': 'Ничего не найдено',
  'common.never': 'никогда',
  'common.justNow': 'только что',
  'common.agoSec': '{n}с назад',
  'common.agoMin': '{n}м назад',
  'common.agoHour': '{n}ч назад',
  'common.agoDay': '{n}д назад',
  'common.uptimeDH': '{d}д {h}ч',
  'common.uptimeHM': '{h}ч {m}м',
  'common.uptimeM': '{m}м',

  // Statuses
  'status.online': 'Онлайн',
  'status.offline': 'Офлайн',
  'status.degraded': 'Проблема',
  'status.unknown': 'Неизвестно',
  'status.applied': 'Применено',
  'status.failed': 'Ошибка',
  'status.pending': 'Ожидание',
  'status.rolled_back': 'Откат',

  // Navigation
  'nav.aria': 'Основная навигация',
  'nav.home': 'Обзор',
  'nav.nodes': 'Ноды',
  'nav.profiles': 'Профили',
  'nav.files': 'Файлы',
  'nav.quickJump': 'Быстрый переход (⌘K)',
  'nav.refresh': 'Обновить данные',
  'nav.logout': 'Выйти ({username})',
  'nav.switchLang': 'Switch to English',

  // Auth
  'auth.setupTitle': 'Настройка Raddy Panel',
  'auth.loginTitle': 'Вход в Raddy',
  'auth.setupSubtitle': 'Создайте учётную запись администратора',
  'auth.loginSubtitle': 'Введите данные для входа',
  'auth.username': 'Логин',
  'auth.password': 'Пароль',
  'auth.passwordHint': '(минимум 8 символов)',
  'auth.signingIn': 'Вход...',
  'auth.createAccount': 'Создать аккаунт',
  'auth.signIn': 'Войти',

  // Command Palette
  'palette.placeholder': 'Перейти к ноде, профилю, файлу или разделу...',
  'palette.groupPages': 'Разделы',
  'palette.homeSub': 'Сводка кластера',
  'palette.nodesSub': '{count} серверов',
  'palette.profilesSub': '{count} профилей',
  'palette.filesSub': '{count} файлов',

  // RegionSelect & VarsEditor
  'region.placeholder': 'Выберите страну',
  'region.search': 'Поиск страны...',
  'region.clear': 'Очистить регион',
  'vars.empty': 'Переменных пока нет.',
  'vars.keyHeader': 'Ключ',
  'vars.valueHeader': 'Значение',
  'vars.keyPlaceholder': 'имя_ключа',
  'vars.valuePlaceholder': 'значение',
  'vars.deleteTitle': 'Удалить переменную',

  // HomePage (Overview)
  'home.title': 'Обзор',
  'home.addNode': 'Добавить ноду',
  'home.nodesOnline': 'Ноды онлайн',
  'home.offlineCount': '{count} офлайн',
  'home.allOnline': 'Все на связи',
  'home.noNodes': 'Нет нод',
  'home.streams': 'Потоки',
  'home.connectionsCount': '{count} соединений',
  'home.traffic': 'Трафик',
  'home.config': 'Конфигурация',
  'home.profilesShort': '{count} проф.',
  'home.filesCount': '{count} файлов',
  'home.clusterLoad': 'Нагрузка кластера',
  'home.clusterLoadSub': 'Потоки и средняя загрузка CPU за последний час',
  'home.nodesTitle': 'Ноды',
  'home.noNodesEmpty': 'Нод пока нет — добавьте первый сервер.',

  // NodesPage
  'nodes.title': 'Ноды',
  'nodes.reloadAll': 'Reload всех',
  'nodes.addNode': 'Добавить ноду',
  'nodes.noOnlineToReload': 'Нет онлайн-нод для перезагрузки',
  'nodes.reloadAllConfirmTitle': 'Перезагрузить {count} онлайн-нод?',
  'nodes.reloadAllConfirmDesc':
    'Каждая онлайн-нода получит сигнал SIGUSR1 без обрыва активных туннелей.',
  'nodes.reloadedResult': 'Перезагружено {ok} из {total} нод',
  'nodes.customProfile': 'Пользовательский',
  'nodes.actions': 'Действия',
  'nodes.openNode': 'Открыть ноду',
  'nodes.configuration': 'Конфигурация',
  'nodes.deployConfig': 'Deploy конфига',
  'nodes.deployedRevision': 'Задеплоена ревизия #{rev} на {name}',
  'nodes.deployFailed': 'Ошибка деплоя на {name}',
  'nodes.reloadedNode': 'Перезагружена {name}',
  'nodes.reloadFailed': 'Ошибка перезагрузки',
  'nodes.deleteConfirmTitle': 'Удалить ноду «{name}»?',
  'nodes.deleteConfirmDesc': 'Нода и вся история её ревизий будут удалены из панели.',
  'nodes.deletedNode': 'Удалена нода {name}',
  'nodes.summaryOnline': '{online} / {total} нод онлайн',
  'nodes.summaryStreams': 'потоков',
  'nodes.searchPlaceholder': 'Поиск по имени или профилю...',
  'nodes.emptyTitle': 'Нод пока нет',
  'nodes.notFoundTitle': 'Ноды не найдены',
  'nodes.emptyDesc': 'Добавьте первый сервер Raddy, чтобы выпустить mTLS-сертификат агента.',
  'nodes.notFoundDesc': 'Попробуйте изменить запрос поиска.',
  'nodes.streamsPool': 'Потоки / пул',
  'nodes.trafficDir': 'Трафик ↓ / ↑',
  'nodes.versionUp': 'Версия · Up',
  'nodes.colNode': 'Нода',
  'nodes.colProfileVersion': 'Профиль / Версия',
  'nodes.colStreamsPool': 'Потоки / Пул',
  'nodes.colTraffic': 'Трафик ↓ / ↑',
  'nodes.colTrend': 'Тренд',
  'nodes.viewCards': 'Карточки',
  'nodes.viewRows': 'Строки',
  'nodes.viewTable': 'Таблица',

  // CreateNodeModal
  'createNode.title': 'Добавить ноду',
  'createNode.stepSubtitle': 'Шаг {step} из 2 · {desc}',
  'createNode.step1Desc': 'Параметры сервера и профиль',
  'createNode.step2Desc': 'Подключение raddy-agent',
  'createNode.creating': 'Создание...',
  'createNode.createAndGetKey': 'Создать и получить ключ →',
  'createNode.checkNow': 'Проверить сейчас',
  'createNode.createdToast': 'Нода «{name}» создана',
  'createNode.nameLabel': 'Имя ноды *',
  'createNode.regionLabel': 'Страна / Регион',
  'createNode.hostLabel': 'IP или домен *',
  'createNode.portLabel': 'Порт агента',
  'createNode.profileLabel': 'Профиль конфига',
  'createNode.noProfileLater': 'Без профиля (назначить позже)',
  'createNode.varsLabel': 'Переменные ноды (необязательно)',
  'createNode.agentConnected': 'Агент подключён ({version})',
  'createNode.agentWaiting': 'Ожидание ответа агента ({host}:{port})...',
  'createNode.envLabel': '/etc/raddy/agent.env (показывается один раз)',
  'createNode.envCopied': 'Скопирован agent.env',
  'createNode.envInstructionsPre': 'Сохраните файл в',
  'createNode.envInstructionsMid': '(права 0600) и запустите',

  // EditNodeModal (Node Drawer)
  'editNode.tabOverview': 'Нода',
  'editNode.tabConfig': 'Конфигурация',
  'editNode.modified': 'Изменено',
  'editNode.copyAddr': 'Скопировать адрес',
  'editNode.refreshMetrics': 'Обновить метрики',
  'editNode.more': 'Дополнительно',
  'editNode.rotateKey': 'Перевыпустить ключ',
  'editNode.deleteNode': 'Удалить ноду',
  'editNode.reloadTitle': 'Reload без обрыва туннелей (SIGUSR1)',
  'editNode.deployedToast': 'Конфиг задеплоен на {name}',
  'editNode.deployErrToast': 'Ошибка деплоя ({reason})',
  'editNode.autoRollback': 'авто-откат',
  'editNode.savedToast': 'Сохранено: {name}',
  'editNode.validToast': 'Конфиг валиден (raddy validate)',
  'editNode.invalidToast': 'Ошибка валидации',
  'editNode.reloadOkToast': 'Reload (SIGUSR1) выполнен на {name}',
  'editNode.reloadErrToast': 'Ошибка reload',
  'editNode.statusRefreshed': 'Статус обновлён',
  'editNode.rotateConfirmTitle': 'Перевыпустить ключ агента для «{name}»?',
  'editNode.rotateConfirmDesc':
    'Будет выпущен новый mTLS-сертификат. Его потребуется обновить в /etc/raddy/agent.env на сервере.',
  'editNode.rotateConfirmBtn': 'Перевыпустить',
  'editNode.rotateOkToast': 'Выпущен новый ключ агента',
  'editNode.deleteConfirmDesc': 'Нода будет удалена из панели.',
  'editNode.discardTitle': 'Закрыть без сохранения?',
  'editNode.discardDesc': 'На ноде «{name}» есть несохранённые изменения.',
  'editNode.discardBtn': 'Отбросить',
  'editNode.validateOk': 'Проверка прошла успешно',
  'editNode.appliedOk': 'Конфигурация применена',
  'editNode.stageError': 'Ошибка на этапе {stage}{rollback}',
  'editNode.rolledBackSuffix': ' (выполнен откат)',
  'editNode.newEnvLabel': 'Новый /etc/raddy/agent.env (показывается один раз)',
  'editNode.newEnvCopied': 'Скопирован новый agent.env',
  'editNode.memory': 'Память',
  'editNode.streams': 'Потоки',
  'editNode.traffic': 'Трафик',
  'editNode.agent': 'Агент',
  'editNode.agentVersion': 'агент v{version}',
  'editNode.connection': 'Подключение',
  'editNode.nodeName': 'Имя ноды',
  'editNode.hostAddr': 'Адрес хоста',
  'editNode.profileTitle': 'Профиль конфига',
  'editNode.openEditor': 'В редактор',
  'editNode.noProfileCustom': 'Без профиля (свой конфиг)',
  'editNode.nodeVars': 'Переменные ноды',
  'editNode.varsEmpty': 'Переопределений нет — применяются значения по умолчанию из профиля.',
  'editNode.files': 'Файлы',
  'editNode.unresolvedVars': 'Незаданные переменные: {vars}',

  // ProfilesPage
  'profiles.title': 'Профили конфигов',
  'profiles.newProfile': 'Новый профиль',
  'profiles.emptyTitle': 'Профилей пока нет',
  'profiles.emptyDesc': 'Создайте первый шаблон Raddyfile или JSON и назначьте его нодам.',
  'profiles.readyToEdit': 'Готов к редактированию',
  'profiles.loaded': '{format} загружен',
  'profiles.jsonError': 'Ошибка JSON: {msg}',
  'profiles.invalidJson': 'Некорректный JSON',
  'profiles.savedStatus': 'Профиль сохранён',
  'profiles.savedToast': 'Сохранён профиль «{name}»',
  'profiles.attachOnlineToValidate':
    'Привяжите хотя бы одну онлайн-ноду к профилю для удалённой проверки',
  'profiles.validDefaultMsg': 'Конфиг Raddy валиден',
  'profiles.validateOkToast': 'Валидация пройдена на {name}',
  'profiles.validateErrToast': 'Ошибка валидации на {name}',
  'profiles.jsonFormatted': 'JSON отформатирован',
  'profiles.formatError': 'Ошибка формата: {msg}',
  'profiles.raddyfileFormatted': 'Форматирование Raddyfile очищено',
  'profiles.createdToast': 'Создан профиль «{name}»',
  'profiles.switchUnsavedTitle': 'Переключить профиль без сохранения?',
  'profiles.switchUnsavedDesc': 'Несохранённые правки в «{name}» будут потеряны.',
  'profiles.switchBtn': 'Переключить',
  'profiles.deleteTitle': 'Удалить профиль «{name}»?',
  'profiles.deleteWithNodes': 'К профилю привязано нод: {count}. Они будут отвязаны.',
  'profiles.deletePermanent': 'Профиль будет удалён без возможности восстановления.',
  'profiles.deletedToast': 'Удалён профиль «{name}»',
  'profiles.nodesCount': '{count} нод',
  'profiles.unsaved': 'Не сохранено',
  'profiles.updatedMeta': '{count} нод · обновлён {time}',
  'profiles.deleteProfile': 'Удалить профиль',
  'profiles.varsCount': 'Переменных: {count}',
  'profiles.exitFullscreen': 'Выйти из полноэкранного режима',
  'profiles.fullscreen': 'На весь экран',
  'profiles.validateOnNodeTitle': 'Проверить конфиг на {name}',
  'profiles.attachOnlineHint': 'Привяжите онлайн-ноду для проверки',
  'profiles.validate': 'Проверить',
  'profiles.format': 'Формат',
  'profiles.templateVars': 'Переменные шаблона',
  'profiles.varsPlaceholderHint':
    'Используйте {{name}} в конфиге, чтобы задавать значения для каждой ноды.',
  'profiles.copiedVar': 'Скопировано {{{name}}}',
  'profiles.varsDefaultsNote':
    'Значения по умолчанию задаются в настройках профиля, переопределения — в ноде.',
  'profiles.nodesCardTitle': 'Ноды ({count})',
  'profiles.deployArrow': 'Деплой →',
  'profiles.noAttachedNodes': 'Не назначен ни на одну ноду',
  'profiles.filesCardTitle': 'Файлы ({count})',
  'profiles.copyPathTitle': 'Нажмите, чтобы скопировать путь',
  'profiles.copiedPath': 'Скопирован путь {path}',
  'profiles.settingsTitle': 'Настройки профиля',
  'profiles.fieldName': 'Название',
  'profiles.fieldNameReq': 'Название *',
  'profiles.fieldDesc': 'Описание',
  'profiles.fieldDescPlaceholder': 'Краткая заметка',
  'profiles.fieldFormat': 'Формат',
  'profiles.defaultVars': 'Переменные по умолчанию',
  'profiles.defaultVarsEmpty': 'Значений по умолчанию нет.',
  'profiles.createTitle': 'Новый профиль конфига',
  'profiles.createSubtitle': 'Создать шаблон Raddyfile или JSON',
  'profiles.createBtn': 'Создать профиль',
  'profiles.newDescPlaceholder': 'Назначение профиля',

  // ActiveNodesModal
  'deployProfile.title': 'Деплой «{name}»',
  'deployProfile.titleDefault': 'Деплой',
  'deployProfile.subtitle': '{count} привязанных нод · без обрыва туннелей',
  'deployProfile.deploying': 'Деплой...',
  'deployProfile.deployCount': 'Задеплоить ({count})',
  'deployProfile.deployedToast': 'Задеплоено на {count} нод{failed}',
  'deployProfile.failedSuffix': ', ошибок: {count}',
  'deployProfile.empty':
    'К этому профилю пока не привязана ни одна нода. Назначьте профиль в шторке ноды.',
  'deployProfile.targetNodes': 'Целевые ноды ({count})',
  'deployProfile.validateNotePre':
    'Перед перезагрузкой агент автоматически проверяет итоговый конфиг через',
  'deployProfile.validateNotePost': 'и откатывается при ошибке.',

  // FilesPage
  'files.title': 'Файлы',
  'files.addFile': 'Добавить файл',
  'files.kind.cidr_list': 'Списки IP',
  'files.kind.waf_rules': 'Правила WAF',
  'files.kind.tls_cert': 'Сертификат',
  'files.kind.tls_key': 'Ключ TLS',
  'files.kind.snippet': 'Фрагмент',
  'files.emptyContentErr': 'Содержимое файла не может быть пустым',
  'files.updatedToast': 'Обновлён файл «{name}»',
  'files.createdToast': 'Создан файл «{name}»',
  'files.deleteTitle': 'Удалить файл «{name}»?',
  'files.deleteDesc': 'managed/{path} будет удалён из панели и отвязан от нод.',
  'files.deletedToast': 'Удалён файл «{name}»',
  'files.dropTitle': 'Перетащите файл сюда или нажмите для загрузки',
  'files.dropSub': 'Файлы доставляются агентом рядом с Raddyfile при деплое',
  'files.emptyTitle': 'Файлов пока нет',
  'files.emptyDesc':
    'Добавьте списки CIDR, правила WAF, сертификаты или фрагменты для доставки на ноды.',
  'files.colFile': 'Файл',
  'files.colPath': 'Путь на ноде',
  'files.colSize': 'Размер',
  'files.colMode': 'Права',
  'files.colUpdated': 'Обновлён',
  'files.hidden': 'скрыт',
  'files.copyPath': 'Копировать путь',
  'files.deleteFile': 'Удалить файл',
  'files.newFileTitle': 'Новый файл',
  'files.newFileSub': 'Синхронизируется в managed/<path>',
  'files.secretTitle': 'Секретный файл (0600)',
  'files.secretDesc': 'Ограниченные права на ноде и скрытие содержимого в интерфейсе',
  'files.relPathLabel': 'Относительный путь *',
  'files.typeLabel': 'Тип',
  'files.contentLabel': 'Содержимое',
  'files.secretReplaceHint': '(введите новое значение для замены)',
} as const;

export type TranslationKey = keyof typeof ru;

const en: Record<TranslationKey, string> = {
  // Common
  'common.loading': 'Loading...',
  'common.close': 'Close',
  'common.cancel': 'Cancel',
  'common.confirm': 'Confirm',
  'common.save': 'Save',
  'common.delete': 'Delete',
  'common.add': 'Add',
  'common.edit': 'Edit',
  'common.copy': 'Copy',
  'common.copied': 'Copied',
  'common.done': 'Done',
  'common.back': 'Back',
  'common.all': 'All',
  'common.settings': 'Settings',
  'common.snippet': 'Snippet',
  'common.notFound': 'Not found',
  'common.nothingFound': 'Nothing found',
  'common.never': 'never',
  'common.justNow': 'just now',
  'common.agoSec': '{n}s ago',
  'common.agoMin': '{n}m ago',
  'common.agoHour': '{n}h ago',
  'common.agoDay': '{n}d ago',
  'common.uptimeDH': '{d}d {h}h',
  'common.uptimeHM': '{h}h {m}m',
  'common.uptimeM': '{m}m',

  // Statuses
  'status.online': 'Online',
  'status.offline': 'Offline',
  'status.degraded': 'Degraded',
  'status.unknown': 'Unknown',
  'status.applied': 'Applied',
  'status.failed': 'Failed',
  'status.pending': 'Pending',
  'status.rolled_back': 'Rolled back',

  // Navigation
  'nav.aria': 'Main navigation',
  'nav.home': 'Overview',
  'nav.nodes': 'Nodes',
  'nav.profiles': 'Profiles',
  'nav.files': 'Files',
  'nav.quickJump': 'Quick jump (⌘K)',
  'nav.refresh': 'Refresh data',
  'nav.logout': 'Sign out ({username})',
  'nav.switchLang': 'Переключить на русский',

  // Auth
  'auth.setupTitle': 'Set up Raddy Panel',
  'auth.loginTitle': 'Sign in to Raddy',
  'auth.setupSubtitle': 'Create an administrator account',
  'auth.loginSubtitle': 'Enter your credentials',
  'auth.username': 'Username',
  'auth.password': 'Password',
  'auth.passwordHint': '(min. 8 characters)',
  'auth.signingIn': 'Signing in...',
  'auth.createAccount': 'Create account',
  'auth.signIn': 'Sign in',

  // Command Palette
  'palette.placeholder': 'Jump to node, profile, file, or section...',
  'palette.groupPages': 'Sections',
  'palette.homeSub': 'Cluster summary',
  'palette.nodesSub': '{count} servers',
  'palette.profilesSub': '{count} profiles',
  'palette.filesSub': '{count} files',

  // RegionSelect & VarsEditor
  'region.placeholder': 'Select country',
  'region.search': 'Search country...',
  'region.clear': 'Clear region',
  'vars.empty': 'No variables yet.',
  'vars.keyHeader': 'Key',
  'vars.valueHeader': 'Value',
  'vars.keyPlaceholder': 'key_name',
  'vars.valuePlaceholder': 'value',
  'vars.deleteTitle': 'Remove variable',

  // HomePage (Overview)
  'home.title': 'Overview',
  'home.addNode': 'Add node',
  'home.nodesOnline': 'Nodes online',
  'home.offlineCount': '{count} offline',
  'home.allOnline': 'All reachable',
  'home.noNodes': 'No nodes',
  'home.streams': 'Streams',
  'home.connectionsCount': '{count} connections',
  'home.traffic': 'Traffic',
  'home.config': 'Configuration',
  'home.profilesShort': '{count} prof.',
  'home.filesCount': '{count} files',
  'home.clusterLoad': 'Cluster load',
  'home.clusterLoadSub': 'Active streams and average CPU over the last hour',
  'home.nodesTitle': 'Nodes',
  'home.noNodesEmpty': 'No nodes yet — add your first server.',

  // NodesPage
  'nodes.title': 'Nodes',
  'nodes.reloadAll': 'Reload all',
  'nodes.addNode': 'Add node',
  'nodes.noOnlineToReload': 'No online nodes to reload',
  'nodes.reloadAllConfirmTitle': 'Reload {count} online nodes?',
  'nodes.reloadAllConfirmDesc':
    'Each online node will receive SIGUSR1 without dropping active tunnels.',
  'nodes.reloadedResult': 'Reloaded {ok} of {total} nodes',
  'nodes.customProfile': 'Custom',
  'nodes.actions': 'Actions',
  'nodes.openNode': 'Open node',
  'nodes.configuration': 'Configuration',
  'nodes.deployConfig': 'Deploy config',
  'nodes.deployedRevision': 'Deployed revision #{rev} to {name}',
  'nodes.deployFailed': 'Deploy failed on {name}',
  'nodes.reloadedNode': 'Reloaded {name}',
  'nodes.reloadFailed': 'Reload failed',
  'nodes.deleteConfirmTitle': 'Delete node "{name}"?',
  'nodes.deleteConfirmDesc': 'The node and its revision history will be removed from the panel.',
  'nodes.deletedNode': 'Deleted node {name}',
  'nodes.summaryOnline': '{online} / {total} nodes online',
  'nodes.summaryStreams': 'streams',
  'nodes.searchPlaceholder': 'Search by name or profile...',
  'nodes.emptyTitle': 'No nodes yet',
  'nodes.notFoundTitle': 'No nodes found',
  'nodes.emptyDesc': 'Add your first Raddy server to issue an agent mTLS certificate.',
  'nodes.notFoundDesc': 'Try adjusting your search query.',
  'nodes.streamsPool': 'Streams / pool',
  'nodes.trafficDir': 'Traffic ↓ / ↑',
  'nodes.versionUp': 'Version · Up',
  'nodes.colNode': 'Node',
  'nodes.colProfileVersion': 'Profile / Version',
  'nodes.colStreamsPool': 'Streams / Pool',
  'nodes.colTraffic': 'Traffic ↓ / ↑',
  'nodes.colTrend': 'Trend',
  'nodes.viewCards': 'Cards',
  'nodes.viewRows': 'Rows',
  'nodes.viewTable': 'Table',

  // CreateNodeModal
  'createNode.title': 'Add node',
  'createNode.stepSubtitle': 'Step {step} of 2 · {desc}',
  'createNode.step1Desc': 'Server details & profile',
  'createNode.step2Desc': 'Connect raddy-agent',
  'createNode.creating': 'Creating...',
  'createNode.createAndGetKey': 'Create & issue key →',
  'createNode.checkNow': 'Check now',
  'createNode.createdToast': 'Node "{name}" created',
  'createNode.nameLabel': 'Node name *',
  'createNode.regionLabel': 'Country / Region',
  'createNode.hostLabel': 'IP or hostname *',
  'createNode.portLabel': 'Agent port',
  'createNode.profileLabel': 'Config profile',
  'createNode.noProfileLater': 'No profile (assign later)',
  'createNode.varsLabel': 'Node variables (optional)',
  'createNode.agentConnected': 'Agent connected ({version})',
  'createNode.agentWaiting': 'Waiting for agent ({host}:{port})...',
  'createNode.envLabel': '/etc/raddy/agent.env (shown once)',
  'createNode.envCopied': 'Copied agent.env',
  'createNode.envInstructionsPre': 'Save this file to',
  'createNode.envInstructionsMid': '(mode 0600) and run',

  // EditNodeModal (Node Drawer)
  'editNode.tabOverview': 'Node',
  'editNode.tabConfig': 'Configuration',
  'editNode.modified': 'Modified',
  'editNode.copyAddr': 'Copy address',
  'editNode.refreshMetrics': 'Refresh metrics',
  'editNode.more': 'More',
  'editNode.rotateKey': 'Rotate key',
  'editNode.deleteNode': 'Delete node',
  'editNode.reloadTitle': 'Reload without dropping tunnels (SIGUSR1)',
  'editNode.deployedToast': 'Config deployed to {name}',
  'editNode.deployErrToast': 'Deploy failed ({reason})',
  'editNode.autoRollback': 'auto-rollback',
  'editNode.savedToast': 'Saved: {name}',
  'editNode.validToast': 'Config is valid (raddy validate)',
  'editNode.invalidToast': 'Validation failed',
  'editNode.reloadOkToast': 'Reload (SIGUSR1) completed on {name}',
  'editNode.reloadErrToast': 'Reload failed',
  'editNode.statusRefreshed': 'Status refreshed',
  'editNode.rotateConfirmTitle': 'Rotate agent key for "{name}"?',
  'editNode.rotateConfirmDesc':
    'A new mTLS certificate will be issued. Update /etc/raddy/agent.env on the server.',
  'editNode.rotateConfirmBtn': 'Rotate key',
  'editNode.rotateOkToast': 'Issued new agent key',
  'editNode.deleteConfirmDesc': 'The node will be removed from the panel.',
  'editNode.discardTitle': 'Close without saving?',
  'editNode.discardDesc': 'Node "{name}" has unsaved changes.',
  'editNode.discardBtn': 'Discard',
  'editNode.validateOk': 'Validation succeeded',
  'editNode.appliedOk': 'Configuration applied',
  'editNode.stageError': 'Failed at stage {stage}{rollback}',
  'editNode.rolledBackSuffix': ' (rolled back)',
  'editNode.newEnvLabel': 'New /etc/raddy/agent.env (shown once)',
  'editNode.newEnvCopied': 'Copied new agent.env',
  'editNode.memory': 'Memory',
  'editNode.streams': 'Streams',
  'editNode.traffic': 'Traffic',
  'editNode.agent': 'Agent',
  'editNode.agentVersion': 'agent v{version}',
  'editNode.connection': 'Connection',
  'editNode.nodeName': 'Node name',
  'editNode.hostAddr': 'Host address',
  'editNode.profileTitle': 'Config profile',
  'editNode.openEditor': 'Open editor',
  'editNode.noProfileCustom': 'No profile (custom config)',
  'editNode.nodeVars': 'Node variables',
  'editNode.varsEmpty': 'No overrides — profile defaults apply.',
  'editNode.files': 'Files',
  'editNode.unresolvedVars': 'Unresolved variables: {vars}',

  // ProfilesPage
  'profiles.title': 'Config profiles',
  'profiles.newProfile': 'New profile',
  'profiles.emptyTitle': 'No profiles yet',
  'profiles.emptyDesc': 'Create your first Raddyfile or JSON template and assign it to nodes.',
  'profiles.readyToEdit': 'Ready to edit',
  'profiles.loaded': '{format} loaded',
  'profiles.jsonError': 'JSON error: {msg}',
  'profiles.invalidJson': 'Invalid JSON',
  'profiles.savedStatus': 'Profile saved',
  'profiles.savedToast': 'Saved profile "{name}"',
  'profiles.attachOnlineToValidate':
    'Assign at least one online node to this profile for remote validation',
  'profiles.validDefaultMsg': 'Raddy config is valid',
  'profiles.validateOkToast': 'Validation passed on {name}',
  'profiles.validateErrToast': 'Validation failed on {name}',
  'profiles.jsonFormatted': 'JSON formatted',
  'profiles.formatError': 'Format error: {msg}',
  'profiles.raddyfileFormatted': 'Raddyfile whitespace cleaned',
  'profiles.createdToast': 'Created profile "{name}"',
  'profiles.switchUnsavedTitle': 'Switch profile without saving?',
  'profiles.switchUnsavedDesc': 'Unsaved edits in "{name}" will be lost.',
  'profiles.switchBtn': 'Switch',
  'profiles.deleteTitle': 'Delete profile "{name}"?',
  'profiles.deleteWithNodes': '{count} nodes use this profile and will be detached.',
  'profiles.deletePermanent': 'This profile will be permanently deleted.',
  'profiles.deletedToast': 'Deleted profile "{name}"',
  'profiles.nodesCount': '{count} nodes',
  'profiles.unsaved': 'Unsaved',
  'profiles.updatedMeta': '{count} nodes · updated {time}',
  'profiles.deleteProfile': 'Delete profile',
  'profiles.varsCount': 'Variables: {count}',
  'profiles.exitFullscreen': 'Exit fullscreen',
  'profiles.fullscreen': 'Fullscreen',
  'profiles.validateOnNodeTitle': 'Validate config on {name}',
  'profiles.attachOnlineHint': 'Assign an online node to validate',
  'profiles.validate': 'Validate',
  'profiles.format': 'Format',
  'profiles.templateVars': 'Template variables',
  'profiles.varsPlaceholderHint':
    'Use {{name}} in the config to customize values per node.',
  'profiles.copiedVar': 'Copied {{{name}}}',
  'profiles.varsDefaultsNote':
    'Default values are configured in profile settings; per-node overrides live in each node.',
  'profiles.nodesCardTitle': 'Nodes ({count})',
  'profiles.deployArrow': 'Deploy →',
  'profiles.noAttachedNodes': 'Not assigned to any node',
  'profiles.filesCardTitle': 'Files ({count})',
  'profiles.copyPathTitle': 'Click to copy path',
  'profiles.copiedPath': 'Copied path {path}',
  'profiles.settingsTitle': 'Profile settings',
  'profiles.fieldName': 'Name',
  'profiles.fieldNameReq': 'Name *',
  'profiles.fieldDesc': 'Description',
  'profiles.fieldDescPlaceholder': 'Short note',
  'profiles.fieldFormat': 'Format',
  'profiles.defaultVars': 'Default variables',
  'profiles.defaultVarsEmpty': 'No default values.',
  'profiles.createTitle': 'New config profile',
  'profiles.createSubtitle': 'Create a Raddyfile or JSON template',
  'profiles.createBtn': 'Create profile',
  'profiles.newDescPlaceholder': 'Profile purpose',

  // ActiveNodesModal
  'deployProfile.title': 'Deploy "{name}"',
  'deployProfile.titleDefault': 'Deploy',
  'deployProfile.subtitle': '{count} assigned nodes · zero tunnel drops',
  'deployProfile.deploying': 'Deploying...',
  'deployProfile.deployCount': 'Deploy ({count})',
  'deployProfile.deployedToast': 'Deployed to {count} nodes{failed}',
  'deployProfile.failedSuffix': ', failed: {count}',
  'deployProfile.empty':
    'No nodes are assigned to this profile yet. Assign it in a node drawer.',
  'deployProfile.targetNodes': 'Target nodes ({count})',
  'deployProfile.validateNotePre':
    'Before reloading, the agent automatically checks the rendered config with',
  'deployProfile.validateNotePost': 'and rolls back on failure.',

  // FilesPage
  'files.title': 'Files',
  'files.addFile': 'Add file',
  'files.kind.cidr_list': 'IP lists',
  'files.kind.waf_rules': 'WAF rules',
  'files.kind.tls_cert': 'Certificate',
  'files.kind.tls_key': 'TLS key',
  'files.kind.snippet': 'Snippet',
  'files.emptyContentErr': 'File content cannot be empty',
  'files.updatedToast': 'Updated file "{name}"',
  'files.createdToast': 'Created file "{name}"',
  'files.deleteTitle': 'Delete file "{name}"?',
  'files.deleteDesc': 'managed/{path} will be removed from the panel and detached from nodes.',
  'files.deletedToast': 'Deleted file "{name}"',
  'files.dropTitle': 'Drop a file here or click to upload',
  'files.dropSub': 'Files are synced next to Raddyfile by the agent on deploy',
  'files.emptyTitle': 'No files yet',
  'files.emptyDesc':
    'Add CIDR lists, WAF rules, certificates, or snippets to sync to your nodes.',
  'files.colFile': 'File',
  'files.colPath': 'Node path',
  'files.colSize': 'Size',
  'files.colMode': 'Mode',
  'files.colUpdated': 'Updated',
  'files.hidden': 'hidden',
  'files.copyPath': 'Copy path',
  'files.deleteFile': 'Delete file',
  'files.newFileTitle': 'New file',
  'files.newFileSub': 'Synced to managed/<path>',
  'files.secretTitle': 'Secret file (0600)',
  'files.secretDesc': 'Restricted file permissions on node and masked content in UI',
  'files.relPathLabel': 'Relative path *',
  'files.typeLabel': 'Type',
  'files.contentLabel': 'Content',
  'files.secretReplaceHint': '(enter new content to replace)',
};

const DICTS: Record<Locale, Record<TranslationKey, string>> = { ru, en };

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {
    // ignore storage errors
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  }
  return 'ru';
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === 'ru' ? 'en' : 'ru';
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>): string => {
      let str = DICTS[locale][key] ?? DICTS.ru[key] ?? key;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          str = str.replaceAll(`{${k}}`, String(v));
        }
      }
      return str;
    },
    [locale],
  );

  return (
    <I18nContext.Provider value={{ locale, setLocale, toggleLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
