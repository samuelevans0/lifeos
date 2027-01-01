import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui

// SamuelOS Habits in the bar: today's habits, ticked or counted here the same
// way the Habits card does it. All work goes through sos.mjs, which runs the
// app's own habit model and syncs with os.374585.xyz.
Panel {
  id: root
  moduleName: "samuelevans.habits"
  ipcTarget: "samuelevans.habits"

  readonly property string helper: String(Qt.resolvedUrl("sos.mjs")).replace(/^file:\/\//, "")
  readonly property color fg: bar ? bar.foreground : Commons.Color.foreground
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family

  property var state: ({ signedIn: true, habits: [] })
  property bool loaded: false
  property string error: ""
  property string loginPayload: ""

  readonly property var habits: state.habits || []
  readonly property int remaining: habits.filter(function(h) { return !h.done && !h.frozen }).length

  // Every helper run (a read or a change) goes through one queue and one
  // process. A tap changes the panel at once (applyLocal) and its helper run
  // queues behind any still in flight, so taps are never dropped and never
  // wait on the network. Only the last queued run's reply is shown: earlier
  // ones predate taps the panel already reflects.
  property var queue: []
  property var current: []

  function run(proc, args) {
    if (proc.running) return false
    proc.command = ["node", helper].concat(args)
    proc.running = true
    return true
  }
  function next() {
    if (jobProc.running || queue.length === 0) return
    current = queue[0]
    queue = queue.slice(1)
    run(jobProc, current)
  }
  function refresh() {
    if (jobProc.running || queue.length > 0) return
    queue = [["habits"]]
    next()
  }
  function act(args) {
    error = ""
    applyLocal(args)
    queue = queue.filter(function(job) { return job.length > 1 }).concat([args])
    next()
  }
  function signIn(password) {
    if (!password) return
    error = ""
    loginPayload = JSON.stringify({ password: password }) + "\n"
    run(loginProc, ["login"])
  }
  // What a change will do, shown before the helper has done it: the same
  // rules as habits-model.js toggle and setQuantity. Streaks catch up when
  // the helper replies.
  function applyLocal(args) {
    var list = habits.map(function(h) {
      if (h.id !== args[1]) return h
      var target = Math.max(1, Number(h.target) || 1)
      var value
      if (args[0] === "habit-toggle") value = h.done ? 0 : (h.kind === "quantity" ? target : 1)
      else value = Math.max(0, Math.trunc(Number(args[2])) || 0)
      return Object.assign({}, h, { value: value, done: h.kind === "quantity" ? value >= target : value > 0 })
    })
    state = Object.assign({}, state, { habits: list })
  }
  function accept(text) {
    var r
    try { r = JSON.parse(text) } catch (e) { r = { ok: false, error: "Unexpected reply" } }
    if (!r.ok) {
      // A change failed: drop the queued ones and reload the real state.
      error = r.error || "That didn't work"
      if (current.length > 1) queue = [["habits"]]
    } else if (queue.length === 0) {
      state = r
      loaded = true
    }
    next()
  }
  function openApp() { Quickshell.execDetached(["xdg-open", "https://os.374585.xyz"]); close() }

  onOpenedChanged: { if (opened) { error = ""; refresh() } }

  Process { id: jobProc; stdout: StdioCollector { waitForEnd: true; onStreamFinished: root.accept(text) } }
  Process {
    id: loginProc
    stdinEnabled: true
    onStarted: { write(root.loginPayload); root.loginPayload = "" }
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var r
        try { r = JSON.parse(text) } catch (e) { r = { ok: false, error: "Unexpected reply" } }
        if (r.ok) root.refresh()
        else root.error = r.error || "Sign-in failed"
      }
    }
  }

  Timer { interval: 30000; repeat: true; running: root.opened; onTriggered: root.refresh() }
  Timer { interval: 300000; repeat: true; running: !root.opened; triggeredOnStart: true; onTriggered: root.refresh() }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: "󰹦"
    opacity: root.remaining > 0 || root.opened ? 1 : 0.6
    tooltipText: !root.state.signedIn ? "Habits: sign in to SamuelOS"
      : !root.loaded ? "Habits"
      : root.remaining === 0 ? "Habits: all done today"
      : "Habits: " + root.remaining + " left today"
    onPressed: function(b) {
      if (b === Qt.MiddleButton) root.openApp()
      else root.toggle()
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: panel.loadedContent
    contentWidth: panel.fittedContentWidth(Style.space(340))
    contentHeight: panel.fittedContentHeight(panel.loadedContentHeight)

    content: PanelKeyCatcher {
      anchors.fill: parent
      implicitHeight: column.implicitHeight
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }

      Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        spacing: Style.space(10)

        Row {
          width: parent.width
          Column {
            width: parent.width - openButton.width
            spacing: Style.space(2)
            Plain { text: "Habits"; font.pixelSize: Style.font.title; font.bold: true }
            Plain {
              width: parent.width
              text: !root.state.signedIn ? "Signed out"
                : !root.loaded ? "Loading..."
                : root.state.offline ? "Offline. Showing what was last synced."
                : root.remaining === 0 ? "All done today."
                : root.remaining + " left today"
              opacity: 0.7
              font.pixelSize: Style.font.bodySmall
              elide: Text.ElideRight
            }
          }
          Button {
            id: openButton
            iconText: "󰏌"
            tooltipText: "Open SamuelOS"
            foreground: root.fg; fontFamily: root.fontFamily; bordered: true
            onClicked: root.openApp()
          }
        }

        Plain {
          width: parent.width
          visible: root.error !== ""
          text: root.error
          color: Commons.Color.urgent
          font.pixelSize: Style.font.bodySmall
          wrapMode: Text.Wrap
        }

        // Signed out: the password goes to sos.mjs on stdin and only the
        // session cookie is kept. One sign-in covers both widgets.
        Column {
          width: parent.width
          spacing: Style.space(8)
          visible: !root.state.signedIn
          Plain { width: parent.width; text: "Sign in to SamuelOS to see your habits."; font.pixelSize: Style.font.bodySmall; wrapMode: Text.Wrap }
          TextField {
            id: passwordField
            width: parent.width
            focus: !root.state.signedIn
            password: true
            placeholderText: "SamuelOS password"
            foreground: root.fg
            Keys.onReturnPressed: { root.signIn(text); text = "" }
            Keys.onEnterPressed: { root.signIn(text); text = "" }
            Keys.onEscapePressed: root.close()
          }
          Button {
            text: loginProc.running ? "Signing in..." : "Sign in"
            foreground: root.fg; fontFamily: root.fontFamily; bordered: true; active: true
            onClicked: { root.signIn(passwordField.text); passwordField.text = "" }
          }
          Connections { target: root; function onOpenedChanged() { passwordField.text = "" } }
        }

        Plain {
          visible: root.state.signedIn && root.loaded && root.habits.length === 0
          text: "No habits yet. Add them in SamuelOS."
          opacity: 0.6
          font.pixelSize: Style.font.bodySmall
        }

        Column {
          width: parent.width
          spacing: Style.space(2)
          visible: root.state.signedIn
          Repeater {
            model: root.habits
            delegate: HabitRow { required property var modelData; habit: modelData }
          }
        }
      }
    }
  }

  // A check habit is one tick box. A quantity habit shows value/target with
  // - and + beside it; reaching the target marks it done, as in the app.
  component HabitRow: Rectangle {
    id: row
    property var habit: ({})
    readonly property bool quantity: habit.kind === "quantity"

    width: parent ? parent.width : 0
    height: Math.max(nameText.implicitHeight, Style.space(22)) + Style.space(10)
    radius: Style.spacing.labelGap
    color: hover.hovered ? Qt.rgba(root.fg.r, root.fg.g, root.fg.b, 0.08) : "transparent"
    opacity: habit.frozen ? 0.5 : 1

    HoverHandler { id: hover }

    Plain {
      id: box
      anchors.left: parent.left
      anchors.leftMargin: Style.space(6)
      anchors.verticalCenter: parent.verticalCenter
      text: row.habit.done ? "󰄲" : "󰄱"
      font.pixelSize: Style.font.body
      MouseArea {
        anchors.fill: parent
        anchors.margins: -Style.space(4)
        cursorShape: Qt.PointingHandCursor
        onClicked: root.act(["habit-toggle", row.habit.id])
      }
    }
    Plain {
      id: nameText
      anchors.left: box.right
      anchors.leftMargin: Style.space(8)
      anchors.right: trail.left
      anchors.rightMargin: Style.space(8)
      anchors.verticalCenter: parent.verticalCenter
      text: row.habit.name || ""
      font.pixelSize: Style.font.bodySmall
      elide: Text.ElideRight
    }
    Row {
      id: trail
      anchors.right: parent.right
      anchors.rightMargin: Style.space(6)
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(6)
      Button {
        visible: row.quantity
        text: "-"
        tooltipText: "One less"
        foreground: root.fg; fontFamily: root.fontFamily; bordered: true
        fontSize: Style.font.caption
        enabled: (row.habit.value || 0) > 0
        onClicked: root.act(["habit-set", row.habit.id, String((row.habit.value || 0) - (row.habit.step || 1))])
      }
      Plain {
        anchors.verticalCenter: parent.verticalCenter
        visible: row.quantity
        text: (row.habit.value || 0) + "/" + (row.habit.target || 1) + (row.habit.unit ? " " + row.habit.unit : "")
        opacity: 0.7
        font.pixelSize: Style.font.caption
      }
      Button {
        visible: row.quantity
        text: "+"
        tooltipText: "One more"
        foreground: root.fg; fontFamily: root.fontFamily; bordered: true
        fontSize: Style.font.caption
        onClicked: root.act(["habit-set", row.habit.id, String((row.habit.value || 0) + (row.habit.step || 1))])
      }
      Plain {
        anchors.verticalCenter: parent.verticalCenter
        visible: (row.habit.streak || 0) > 0
        text: row.habit.streak + "d"
        opacity: 0.5
        font.pixelSize: Style.font.caption
      }
    }
  }

  component Plain: Text {
    textFormat: Text.PlainText
    color: root.fg
    font.family: root.fontFamily
  }
}
