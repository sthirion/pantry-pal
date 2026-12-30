export const en = {
  app: { name: 'Pantry Pal' },
  common: {
    loading: 'Loading…',
    retry: 'Try again',
    notSaved: 'Your change was not saved. Please try again.',
  },
  signIn: {
    title: 'Sign in',
    email: 'Email',
    password: 'Password',
    submit: 'Sign in',
    submitting: 'Signing in…',
    invalidCredentials: 'Email or password is incorrect',
    tooManyAttempts: 'Too many attempts, try again in a minute',
    genericError: 'Something went wrong. Please try again.',
    offline: 'You are offline. Connect to the internet to sign in.',
  },
  lists: {
    title: 'Lists',
    empty: 'No lists yet. Add your first list above.',
    loadError: 'Could not load your lists. Please reload the page.',
    count: '{{count, number}}',
    noItemsLeft: 'no items left',
    remaining_one: '{{count, number}} item left',
    remaining_other: '{{count, number}} items left',
    cancel: 'Cancel',
    create: {
      label: 'Add a list',
      submit: 'Add list',
      created: 'List “{{name}}” added',
    },
    errors: {
      empty: 'Enter a list name.',
      tooLong: 'A list name can have at most {{max}} characters.',
      duplicate: 'You already have a list with this name.',
      saveFailed: 'Could not save this list name. Please try again.',
      deleteFailed: 'Could not delete this list. Please try again.',
      updateFailed: 'Could not save this change. Please try again.',
    },
    pane: {
      open: 'Open list',
      selectTitle: 'Select a list',
      selectPrompt: 'Select a list to see its items.',
      selected: 'Showing list {{name}}',
    },
    menu: { button: 'Actions for {{name}}' },
    move: {
      button: 'Reorder {{name}}',
      up: 'Move up',
      down: 'Move down',
      moved: '{{name}} moved to position {{position}} of {{count}}',
      failed: 'Could not move {{name}}. Please try again.',
    },
    rename: {
      button: 'Rename {{name}}',
      short: 'Rename',
      label: 'New name for {{name}}',
      save: 'Save',
    },
    delete: {
      button: 'Delete {{name}}',
      short: 'Delete',
      group: 'Confirm deleting {{name}}',
      confirm_one: 'Delete "{{name}}" and its {{count}} item?',
      confirm_other: 'Delete "{{name}}" and its {{count}} items?',
      confirmButton: 'Delete list',
    },
    favorite: {
      add: 'Add to favourites',
      remove: 'Remove from favourites',
      label: 'Favourite',
      state: 'Favourite list',
      added: 'Added to favourites',
      removed: 'Removed from favourites',
    },
    color: {
      group: 'Colour',
      none: 'No colour',
      red: 'Red',
      orange: 'Orange',
      green: 'Green',
      teal: 'Teal',
      blue: 'Blue',
      purple: 'Purple',
      set: 'Colour set to {{color}}',
      removed: 'Colour removed',
    },
    recovery: {
      heading: 'Changes to review',
      summary_one: '{{count}} change needs your review.',
      summary_other: '{{count}} changes need your review.',
      unnamedList: 'this list',
      field: { name: 'Name', favorite: 'Favourite', color: 'Colour' },
      fieldInline: {
        name: 'name',
        favorite: 'favourite status',
        color: 'colour',
      },
      favoriteYes: 'Favourite',
      favoriteNo: 'Not a favourite',
      serverValue: 'Current value: {{value}}',
      yourValue: 'Your value: {{value}}',
      conflict: {
        message:
          'Someone else changed the {{field}} of "{{name}}" while you were offline. The current value was kept.',
        keep: 'Keep current',
        keepLabel: 'Keep current {{field}} of {{name}}',
        useMine: 'Use my value',
        useMineLabel: 'Use my value for the {{field}} of {{name}}',
      },
      blocked: {
        BASE_VERSION_EXPIRED:
          'Your change to the {{field}} of "{{name}}" is too old to merge automatically. Nothing was applied.',
        BASE_VERSION_AHEAD:
          'Your change to the {{field}} of "{{name}}" was based on a version the server does not have. Nothing was applied.',
        MUTATION_ID_REUSED:
          'Your change to the {{field}} of "{{name}}" could not be sent because its identifier was already used. Nothing was applied.',
        rejected:
          'Your change to the {{field}} of "{{name}}" was not accepted (error {{status}}). Nothing was applied.',
        rejectedInvalid:
          'Your change to the {{field}} of "{{name}}" was not valid. Nothing was applied. Discard it and choose the value again.',
        rejectedForbidden:
          'You do not have access to "{{name}}" for your change to its {{field}}. Nothing was applied.',
        rejectedNameTaken:
          'The new name for "{{name}}" is already used by another list. Nothing was applied.',
        problems: 'Problems with your change to {{name}}',
        problem: '{{field}}: {{message}}',
        discard: 'Discard my change',
        discardLabel: 'Discard my change to the {{field}} of {{name}}',
        retry: 'Apply my change again',
        retryLabel: 'Apply my change again to the {{field}} of {{name}}',
      },
    },
  },
  items: {
    back: 'Back to lists',
    replayName: 'Replay full list name: {{name}}',
    showName: 'Show full list name: {{name}}',
    fullName: 'Full list name',
    close: 'Close',
    loadError: 'Could not load this list. Please reload the page.',
    notFound: 'This list no longer exists.',
    deletedWhileEditing: 'This item was deleted.',
    empty: 'No items yet. Add your first item above.',
    activeSection: 'Items to buy',
    crossedOffSection: 'Crossed Off',
    alreadyOnList: 'Already on the list',
    cancel: 'Cancel',
    crossedOffState: 'Crossed off',
    favoriteState: 'Favourite',
    crossOff: 'Cross off {{name}}',
    restore: 'Restore {{name}}',
    add: { label: 'Add an item', submit: 'Add item' },
    suggestions: {
      label: 'Suggestions',
      count_one: '{{count}} suggestion available',
      count_other: '{{count}} suggestions available',
    },
    errors: {
      empty: 'Enter an item name.',
      tooLong: 'An item name can have at most {{max}} characters.',
      duplicate: 'This list already has an item with this name.',
    },
    menu: { button: 'Actions for {{name}}' },
    rename: {
      short: 'Rename',
      label: 'New name for {{name}}',
      save: 'Save',
    },
    delete: { short: 'Delete' },
    move: {
      up: 'Move up',
      down: 'Move down',
      moved: '{{name}} moved to position {{position}} of {{count}}',
      failed: 'Could not move {{name}}. Please try again.',
    },
    favorite: {
      add: 'Mark as favourite',
      remove: 'Remove favourite',
      added: '{{name}} marked as favourite',
      removed: '{{name}} is no longer a favourite',
      failed: 'Could not change the favourite for {{name}}. Please try again.',
    },
    transfer: {
      loading: 'Loading your lists…',
      loadError:
        'Could not load your lists. Check your connection and try again.',
      retryLoad: 'Try again',
      success: {
        copy: '{{name}} was copied to the other list.',
        move: '{{name}} was moved to the other list.',
      },
      copy: {
        short: 'Copy to list',
        label: 'Copy to list: {{name}}',
        legend: 'Copy {{name}} to another list',
        submit: 'Copy',
      },
      move: {
        short: 'Move to list',
        label: 'Move to list: {{name}}',
        legend: 'Move {{name}} to another list',
        submit: 'Move',
      },
      verb: { copy: 'copy', move: 'move' },
      destination: 'Destination list',
      choose: 'Choose a list',
      busy: '{{name}} (busy)',
      noLists: 'There is no other list to choose.',
      unnamedList: 'another list',
      preview: {
        created: '{{name}} will be added to {{list}}.',
        restored:
          '{{list}} has {{name}} crossed off. It will be put back on the list.',
        unchanged: '{{list}} already has {{name}}. Nothing will be added.',
        removeSource: 'It will be removed from this list.',
      },
      errors: {
        itemLocked:
          '{{name}} is waiting for another copy or move to finish. Try again once it has synced.',
        unavailable: '{{name}} or the list you chose is no longer available.',
        failed: 'Could not start this transfer. Please try again.',
      },
      lock: {
        source: {
          copy: 'Copying to {{list}}. Waiting to sync.',
          move: 'Moving to {{list}}. Waiting to sync.',
        },
        destination: {
          copy: 'A copy from {{list}} is waiting to sync.',
          move: 'A move from {{list}} is waiting to sync.',
        },
        review: 'Waiting for your review of a copy or move.',
      },
      incoming_one: '{{count}} item is waiting to be added to this list.',
      incoming_other: '{{count}} items are waiting to be added to this list.',
      review: {
        heading: 'Copies and moves to review',
        summary_one: '{{count}} copy or move needs your review.',
        summary_other: '{{count}} copies or moves need your review.',
        conflict:
          'Could not {{verb}} "{{name}}" to "{{list}}" because it or that list changed or was removed. Nothing was changed.',
        idReused:
          'Could not {{verb}} "{{name}}" to "{{list}}" because its identifier was already used. Nothing was changed.',
        invalid:
          'Could not {{verb}} "{{name}}" to "{{list}}" because the request was not valid. Nothing was changed.',
        forbidden:
          'You do not have access to {{verb}} "{{name}}" to "{{list}}". Nothing was changed.',
        notFound:
          'Could not {{verb}} "{{name}}" to "{{list}}" because the item or the list was not found. Nothing was changed.',
        rejected:
          'Could not {{verb}} "{{name}}" to "{{list}}" (error {{status}}). Nothing was changed.',
        edited:
          'The server did not accept the {{verb}} of "{{name}}" to "{{list}}".',
        editedDetails:
          'The destination has edits made while this transfer was pending. Keep those edits, or revert the pending effect to restore the previous destination state.',
        keep: 'Keep my edits',
        keepLabel: 'Keep my edits to {{name}}',
        revert: 'Revert pending effect',
        revertLabel: 'Revert the pending transfer effect for {{name}}',
        unavailable:
          '{{name}} or the destination list is no longer here, so this cannot be tried again. Cancel it.',
        cancel: 'Cancel',
        cancelLabel: 'Cancel the {{verb}} of {{name}} to {{list}}',
        retry: 'Try again',
        retryLabel: 'Try again to {{verb}} {{name}} to {{list}}',
      },
    },
    recovery: {
      heading: 'Changes to review',
      summary_one: '{{count}} change needs your review.',
      summary_other: '{{count}} changes need your review.',
      unnamedItem: 'this item',
      field: { name: 'Name', crossedOff: 'Crossed off', favorite: 'Favourite' },
      yes: 'Yes',
      no: 'No',
      serverValue: 'Current value: {{value}}',
      yourValue: 'Your value: {{value}}',
      conflict: {
        message:
          'Someone else changed "{{name}}" while you were offline. The current value was kept.',
        keep: 'Keep current',
        keepLabel: 'Keep current value of {{name}}',
        useMine: 'Use my value',
        useMineLabel: 'Use my value for {{name}}',
      },
      blocked: {
        BASE_VERSION_EXPIRED:
          'Your change to "{{name}}" is too old to merge automatically. Nothing was applied.',
        BASE_VERSION_AHEAD:
          'Your change to "{{name}}" was based on a version the server does not have. Nothing was applied.',
        MUTATION_ID_REUSED:
          'Your change to "{{name}}" could not be sent because its identifier was already used. Nothing was applied.',
        missingFavoriteTime:
          'Your favourite change to "{{name}}" is missing the time it was made, so it cannot be ordered against other changes. Nothing was applied.',
        rejected:
          'Your change to "{{name}}" was not accepted (error {{status}}). Nothing was applied.',
        rejectedInvalid:
          'Your change to "{{name}}" was not valid. Nothing was applied. Discard it and enter the value again.',
        rejectedForbidden:
          'You do not have access to the list for your change to "{{name}}". Nothing was applied.',
        rejectedNotFound:
          'Your change to "{{name}}" could not be applied because the item was not found in this list. Nothing was applied.',
        problems: 'Problems with your change to {{name}}',
        problem: '{{field}}: {{message}}',
        discard: 'Discard my change',
        discardLabel: 'Discard my change to {{name}}',
        retry: 'Apply my change again',
        retryLabel: 'Apply my change again for {{name}}',
      },
    },
    clear: {
      button: 'Clear crossed off',
      group: 'Confirm clearing crossed-off items',
      confirm_one: 'Remove {{count}} crossed-off item?',
      confirm_other: 'Remove {{count}} crossed-off items?',
      confirmButton: 'Clear crossed off',
    },
  },
  manage: {
    title: 'Manage items',
    localError:
      'Could not read the items saved on this device. Please reload the page.',
    unauthorized: 'Your session has expired. Sign in to see items.',
    forbidden: 'Access denied. You do not have access to these items.',
    empty: 'No items yet. Items appear here once you add them to a list.',
    offline: 'You are offline. Showing the items saved on this device.',
    offlineNoCache:
      'You are offline. Connect to the internet to load saved items. Showing the items that exist only on this device.',
    offlineUnproven:
      'You are offline, so saved items could not be loaded. Connect to the internet to load them.',
    stale: 'Could not refresh saved items. The items shown may be out of date.',
    refreshFailedNoNames:
      'Could not load saved items. Check your connection and try again.',
    capNotice:
      'Shows up to {{count, number}} of the most recently used saved items. Older saved items may not appear.',
    partialNotice:
      'Some items exist only on this device, so the list may be incomplete.',
    search: { label: 'Search items', clear: 'Clear search' },
    listLabel: 'Items',
    total_one: '{{count, number}} item',
    total_other: '{{count, number}} items',
    results_one: 'Showing {{shown, number}} of {{count, number}} item',
    results_other: 'Showing {{shown, number}} of {{count, number}} items',
    noMatch: 'No items match "{{term}}".',
    editOffline: 'Renaming and deleting items needs a connection.',
    rename: {
      button: 'Rename {{name}}',
      label: 'New name for {{name}}',
      save: 'Save',
      cancel: 'Cancel',
      done: '“{{name}}” renamed to “{{newName}}”',
      onList:
        '“{{name}}” is already on: {{lists}}. Remove one of the two items there first.',
      failed: 'Could not rename “{{name}}”. Please try again.',
      unsynced:
        'Changes on this device are still being sent. Try renaming “{{name}}” again once they have synced.',
      notSaved:
        '“{{name}}” isn’t saved for your household yet, so it can’t be renamed.',
    },
    delete: {
      button: 'Delete {{name}}',
      confirmTitle: 'Delete “{{name}}”?',
      confirmBody: 'It will no longer be suggested when adding items.',
      confirm: 'Delete',
      cancel: 'Cancel',
      blockedTitle: '“{{name}}” can’t be deleted',
      blockedBody: 'It is on these lists:',
      close: 'Close',
      done: '“{{name}}” deleted',
      failed: 'Could not delete “{{name}}”. Please try again.',
    },
  },
  account: {
    menuLabel: 'Account menu for {{name}}',
  },
  nav: {
    back: 'Back',
    comingSoon: 'This screen is coming soon.',
    account: 'Account',
    profile: 'Profile',
    credentials: 'Credentials',
    manage: 'Manage',
    lists: 'Lists',
    items: 'Items',
    settings: 'Settings',
    fontSize: 'Font size',
    themes: 'Themes',
    notifications: 'Notifications',
    scanner: 'Scanner',
    version: 'Version {{version}}',
  },
  scanner: {
    title: 'Scan a barcode',
    close: 'Close',
    camera: { starting: 'Starting the camera…' },
    photo: {
      label: 'Take or choose a photo of a barcode',
      preparing: 'Preparing the scanner to read your photo…',
    },
    manual: {
      label: 'Barcode number',
      submit: 'Use number',
      empty: 'Enter a barcode number.',
      invalid:
        'That is not a valid barcode number. Check the digits under the bars.',
    },
    error: {
      denied:
        'Camera access was denied. Allow it in your browser settings, or use a photo or type the number.',
      noCamera: 'No camera was found. Use a photo or type the number.',
      unsupported:
        'This browser cannot open the camera here. Use a photo or type the number.',
      cameraFailed:
        'The camera could not be started. It may be in use by another app. Use a photo or type the number.',
      decoderUnavailable:
        'The scanner is not available. If you are offline, connect once to download it. You can still type the number.',
      unreadablePhoto:
        'No barcode could be read from that photo. Try a sharper, closer photo, or type the number.',
    },
    scanned: 'Scanned {{value}}',
    open: 'Scan a product',
    disabled: {
      message: 'The scanner can be enabled in settings.',
      link: 'Open scanner settings',
    },
    promptOpen: 'Finish naming the current product first',
    outcome: {
      added: 'Added "{{name}}" to {{list}}.',
      crossedOff: 'Crossed off "{{name}}" on {{list}}.',
      restored: 'Restored "{{name}}" on {{list}}.',
      saved: 'Saved "{{name}}" to Manage items.',
      alreadySaved: '"{{name}}" is already saved.',
    },
    failure: {
      invalidBarcode: 'That is not a valid barcode number. Nothing was saved.',
      invalidName: 'Enter a name of 1 to 200 characters.',
      noHousehold:
        'Your household is not known on this device yet, so nothing was saved. Sign in again and retry.',
      saveFailed: 'Could not save the scan on this device. Please try again.',
    },
    prompt: {
      title: 'Name this product',
      barcode: 'Barcode {{barcode}} is not paired with an item yet.',
      label: 'Item name',
      suggestions: 'Suggestions',
      save: 'Save',
      cancel: 'Cancel',
    },
    pairingHeading: 'Scanned products that were not saved',
    pairingRejected:
      'Could not pair barcode {{barcode}} with "{{name}}" (error {{status}}). The pairing was not kept on this device.',
    pairingDismiss: 'Dismiss',
    pairingDismissLabel: 'Dismiss the notice about barcode {{barcode}}',
  },
  settings: {
    scanner: {
      enableLabel: 'Scan with the header button',
      enableDescription:
        'Turns on the scan button in the header of this device. Scanning adds, crosses off or restores items on the open list, or saves the name to Manage items.',
      enableBlocked:
        'This browser would not save the setting, so the scanner stays off.',
      description:
        'Try the barcode scanner on this device. Nothing you scan here is saved.',
      test: 'Test the scanner',
      lastScanned: 'Last scanned: {{value}} ({{source}})',
      source: { camera: 'camera', photo: 'photo', manual: 'manual' },
    },
    notifications: {
      label: 'Notify me about list changes',
      description:
        'This device gets a notification when another member of your household adds, crosses off, restores, or deletes items. Changes made close together are combined into one notification.',
      status: {
        working: 'Working…',
        on: 'Notifications are on for this device.',
        off: 'Notifications are off for this device.',
        pendingRemoval:
          'Notifications are off for this device. The server will be told when you are back online.',
        denied:
          'Notifications are blocked in your browser settings. Allow them for Pantry Pal there to turn them on.',
        unsupported:
          'This browser cannot show notifications. On iPhone or iPad, add Pantry Pal to your home screen (iOS 16.4 or later) and open it from there.',
      },
      problem: {
        notGranted:
          'Permission was not granted, so notifications stay off. You can try again.',
        enableFailed: 'Could not turn on notifications. Please try again.',
        disableFailed:
          'Notifications are off on this device, but the server could not be updated. Please try again.',
      },
    },
    appearance: {
      theme: {
        legend: 'Color theme on this device',
        description:
          'This only changes how Pantry Pal looks on this device. System follows the light or dark setting of your device.',
        options: { system: 'System', light: 'Light', dark: 'Dark' },
      },
      background: {
        legend: 'Household background',
        description: 'Everyone in your household sees the same background.',
        modes: {
          plain: 'Plain',
          seasonal: 'Seasonal',
          uploaded: 'Uploaded image',
        },
        needsImage: 'Upload an image to use the uploaded image option.',
        upload: 'Upload an image',
        replace: 'Replace image',
        uploadHint:
          'JPEG, PNG or WebP. Up to {{megabytes, number}} MB, {{side, number}} pixels on a side and {{megapixels, number}} megapixels.',
        retry: 'Try again',
        confirm: 'Check again',
        loadError:
          'Could not load the household background. The last background this device saw is kept.',
        accessDenied:
          "You do not have access to this household's background settings.",
        status: {
          loading: 'Loading the household background…',
          saving: 'Saving your choice…',
          uploading: 'Uploading your image…',
          reconciling: 'Checking with the server…',
          pending:
            'Your last change may not have been saved. The current background stays as it is until the server confirms.',
          unavailable:
            'The background image is not available on this device right now. Connect to the internet and try again.',
          suppressed:
            "Wide screens do not show background images. Your household's choice is unchanged and returns on a narrower screen.",
        },
        problem: {
          offline:
            'Changing the household background needs a connection. Nothing was changed.',
          invalidImage:
            'That image cannot be used. Choose a JPEG, PNG or WebP within the size limits. Your current background was kept.',
          invalidChoice:
            "That choice could not be saved. Your household's background was not changed.",
          rejected:
            "Could not save the change. Your household's background was not changed. Please try again.",
          denied:
            "You do not have access to change this household's background. Nothing was changed.",
        },
      },
      seasons: {
        legend: 'Hemisphere for seasonal backgrounds',
        description:
          'Seasonal backgrounds follow the seasons where you are. This is saved on this device only.',
        hemispheres: {
          northern: 'Northern Hemisphere',
          southern: 'Southern Hemisphere',
        },
        useLocation: 'Use my location',
        location: {
          locating: 'Finding your location…',
          located:
            'The hemisphere came from your location. Your exact location is not saved.',
          failed:
            'Your location could not be used, so the hemisphere is unchanged. You can choose it above.',
        },
        manualLabel: 'Season to show on this device',
        notChosen: 'Not chosen',
        names: {
          spring: 'Spring',
          summer: 'Summer',
          autumn: 'Autumn',
          winter: 'Winter',
        },
        outOfRange:
          'The seasonal calendar covers March 2020 to the end of 2100, and the date on this device is outside it. Choose the season to show here. Holiday backgrounds still appear on their dates.',
      },
    },
  },
  signOut: {
    button: 'Sign out',
    pending: 'Signing out…',
    error: 'Could not sign out. Local data was not cleared. Please try again.',
  },
  preservation: {
    heading: 'Names and items needing attention',
    loadError: 'Could not load names waiting to be saved. Please reload.',
    actionError: 'Could not update this name. Please try again.',
    invalidName: 'Enter a name of 1 to 200 characters.',
    pending: 'Saving "{{name}}" for suggestions.',
    review:
      'Could not save "{{name}}" for suggestions (error {{status}}). Review the name and retry.',
    access:
      'Could not save "{{name}}" because household access was denied. Restore access or sign in again, then retry.',
    createAccess:
      'The change for "{{name}}" is waiting because list access was denied. Restore access or sign in again, then retry.',
    retryCreate: 'Retry adding item',
    name: 'Suggestion name',
    retry: 'Save and retry',
    cancel: 'Cancel saving name',
    cancelLabel: 'Cancel saving {{name}}',
    cancelWarning:
      'The name stays on this device. A request already in progress may still have succeeded.',
    confirmCancel: 'Confirm cancellation',
    keepTrying: 'Keep trying',
    dismiss: 'Dismiss',
    notAdded: {
      pending:
        '"{{name}}" was not added to the list. Its name is waiting to be saved for suggestions.',
      review:
        '"{{name}}" was not added to the list. Its name needs attention before it can be saved.',
      'local-only':
        '"{{name}}" was not added to the list. Its name remains on this device.',
      saved:
        '"{{name}}" was not added to the list. Its name was saved for suggestions.',
    },
  },
  session: {
    error: 'We could not check your sign-in status. Please try again.',
    expired: 'Session expired. Please go online to renew your session.',
  },
  sync: {
    online: 'Online',
    offline: 'You are offline. Changes are saved on this device.',
    offlineLabel: 'Offline',
    pending_one: '{{count}} change waiting to sync',
    pending_other: '{{count}} changes waiting to sync',
    reviewSummary_one: '{{count}} change needs review',
    reviewSummary_other: '{{count}} changes need review',
    needsReview_one:
      '{{count}} change needs your review. Open its list to resolve it.',
    needsReview_other:
      '{{count}} changes need your review. Open their lists to resolve them.',
    authRequired: 'Your session has expired. Sign in to keep syncing.',
    signInLink: 'Sign in',
    failure: 'Sync could not finish. Check local storage and try again.',
    unreadable:
      'The server sent a response the app could not read. Your local changes are kept.',
    retry: 'Try syncing again',
    dropped:
      "One of your changes couldn't be saved because the server didn't accept it (error {{status}}). Your lists were refreshed from the server.",
    dismiss: 'Dismiss',
  },
  errorBoundary: {
    title: 'Something went wrong',
    message: 'An unexpected error occurred.',
  },
  notFound: {
    title: 'Page not found',
    link: 'Go to lists',
  },
} as const;
