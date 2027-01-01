using System;
using System.IO;
using System.Threading;
using RSBot.Core;
using RSBot.Core.Components;
using RSBot.Core.Event;
using RSBot.Core.Objects;
using RSBot.Training.Bot;

namespace RSBot.Training.Bundle.Loop;

internal class LoopBundle : IBundle
{
    /// <summary>
    ///     Gets the configuration.
    /// </summary>
    /// <value>
    ///     The configuration.
    /// </value>
    public LoopConfig Config { get; private set; }

    /// <summary>
    ///     Gets a value indicating whether this <see cref="LoopBundle" /> is running.
    /// </summary>
    /// <value>
    ///     <c>true</c> if running; otherwise, <c>false</c>.
    /// </value>
    public bool Running { get; private set; }

    /// <summary>
    ///     Gets a value indicating whether [townscript running].
    /// </summary>
    /// <value>
    ///     <c>true</c> if [townscript running]; otherwise, <c>false</c>.
    /// </value>
    public bool TownscriptRunning { get; private set; }

    // Shopping is a one-time step for a trip to the selected training area.
    // Teleports stop/restart the loop bundle, so this state must survive those restarts.
    private bool _townShoppingCompleted;
    private string _shoppingTargetKey;
    private DateTime _nextDynamicRouteRetryUtc = DateTime.MinValue;
    private int _dynamicRouteFailureCount;
    private string _generatedDynamicScriptPath;
    private bool _travellingToTrainingArea;
    private DateTime _lastTravelBuffErrorUtc = DateTime.MinValue;
    private readonly Timer _travelBuffTimer;

    public LoopBundle()
    {
        _travelBuffTimer = new Timer(OnTravelBuffTimer, null, Timeout.Infinite, Timeout.Infinite);
        EventManager.SubscribeEvent("OnSetTrainingArea", OnTrainingAreaChanged);
    }

    private void OnTravelBuffTimer(object state)
    {
        if (!Running || !_travellingToTrainingArea || TownscriptRunning || !Kernel.Bot.Running)
            return;

        if (Container.Bot == null || Container.Bot.Area.Position.DistanceToPlayer() <= 80)
            return;

        try
        {
            Bundles.TravelBuff.Invoke();
        }
        catch (Exception ex)
        {
            if (DateTime.UtcNow - _lastTravelBuffErrorUtc >= TimeSpan.FromSeconds(30))
            {
                _lastTravelBuffErrorUtc = DateTime.UtcNow;
                Log.Warn("[Travel Buff] Yolculuk buffı kullanılırken hata oluştu: " + ex.Message);
            }
        }
    }

    /// <summary>
    ///     Invokes this instance.
    /// </summary>
    public void Invoke()
    {
        if (!Running)
            return;

        // Cast the first travel buff before summoning a vehicle. While mounted,
        // Silkroad does not allow normal skill casting; the periodic worker will
        // resume checks whenever the character is on foot.
        if (_travellingToTrainingArea && !TownscriptRunning
            && Container.Bot?.Area != null
            && Container.Bot.Area.Position.DistanceToPlayer() > 80)
            Bundles.TravelBuff.Invoke();

        if (Config.UseVehicle && !Game.Player.HasActiveVehicle && !Game.Player.IsInDungeon)
        {
            Game.Player.SummonVehicle();

            //Wait for the vehicle to spawn
            Thread.Sleep(1000);
        }

        //We don't need to use buffs in town...
        if (Config.CastBuffs && !TownscriptRunning)
            Bundles.Buff.Invoke();
    }

    /// <summary>
    ///     Refreshes this instance.
    /// </summary>
    public void Refresh()
    {
        Config = new LoopConfig
        {
            WalkScript = PlayerConfig.Get<string>("RSBot.Walkback.File"),
            UseSpeedDrug = PlayerConfig.Get<bool>("RSBot.Training.checkUseSpeedDrug", true),
            UseVehicle = PlayerConfig.Get<bool>("RSBot.Training.checkUseMount", true),
            CastBuffs = PlayerConfig.Get<bool>("RSBot.Training.checkCastBuffs", true),
            UseReverse = PlayerConfig.Get<bool>("RSBot.Training.checkBoxUseReverse", false),
        };
    }

    public void Stop()
    {
        if (ScriptManager.Running)
            ScriptManager.Stop();

        if (ShoppingManager.Running)
            ShoppingManager.Stop();

        _travellingToTrainingArea = false;
        _travelBuffTimer.Change(Timeout.Infinite, Timeout.Infinite);
        Bundles.TravelBuff.Stop();
        Running = false;
    }

    /// <summary>
    ///     Starts this instance.
    /// </summary>
    public void Start()
    {
        Running = true;

        Refresh();
        SyncShoppingStateWithTarget();
        CheckForTownScript();

        Running = false;
    }

    /// <summary>
    ///     Keeps the one-time shopping flag scoped to the selected training area.
    /// </summary>
    private void SyncShoppingStateWithTarget()
    {
        var key = string.Join("|",
            PlayerConfig.Get<ushort>("RSBot.Area.Region"),
            PlayerConfig.Get<float>("RSBot.Area.X").ToString(System.Globalization.CultureInfo.InvariantCulture),
            PlayerConfig.Get<float>("RSBot.Area.Y").ToString(System.Globalization.CultureInfo.InvariantCulture));

        if (_shoppingTargetKey == key)
            return;

        _shoppingTargetKey = key;
        _townShoppingCompleted = false;
        _dynamicRouteFailureCount = 0;
        _nextDynamicRouteRetryUtc = DateTime.MinValue;
        Log.Debug("[Navigation] Hedef kasılma alanı değişti; tek seferlik alışveriş ve rota hata durumu sıfırlandı.");
    }

    /// <summary>
    ///     Resets the one-time shopping state after the selected training area is reached.
    /// </summary>
    public void NotifyTrainingAreaReached()
    {
        if (!_townShoppingCompleted)
            return;

        _townShoppingCompleted = false;
        _dynamicRouteFailureCount = 0;
        _nextDynamicRouteRetryUtc = DateTime.MinValue;
        Log.Debug("[Navigation] Kasılma alanına ulaşıldı; sonraki yolculuk için alışveriş ve rota hata durumu sıfırlandı.");
    }

    /// <summary>
    ///     Checks for town script.
    /// </summary>
    public void CheckForTownScript()
    {
        if (ScriptManager.Running)
            return;

        // A town reached after shopping in the registered city is a transit town,
        // not a second shopping stop. Continue directly toward the training area.
        if (_townShoppingCompleted)
        {
            Log.Notify("[Navigation] Alışveriş bu yolculukta zaten tamamlandı; bu şehirde alışveriş atlanıyor.");
            CheckForWalkbackScript();
            return;
        }

        if (PlayerConfig.Get<bool>("RSBot.Protection.checkStopBotOnReturnToTown"))
        {
            Kernel.Bot.Stop();
            return;
        }

        TownscriptRunning = true;
        var completed = TownManager.Run();

        // RunScript is synchronous. Mark shopping complete once the town script
        // returns so a later teleport-triggered Loop.Start cannot run another town script.
        _townShoppingCompleted = completed;
        Log.Notify("[Navigation] Şehir alışverişi tamamlandı; hedef şehre geçişte tekrar edilmeyecek.");

        if (Running && Config.UseReverse)
        {
            var filter = new TypeIdFilter(3, 3, 3, 3);
            var item = Game.Player.Inventory.GetItem(filter);
            if (item != null)
                /*
                    2 => go to last recall point
                    3 => go to last died position
                    7 => select position on map

                    error codes:
                        85: Cannot find the place where you selected as recall point.
                        86: Cannot find the place where you died.
                 */
                if (item.UseTo(3))
                {
                    TownscriptRunning = false;
                    return;
                }
        }

        TownscriptRunning = false;

        Invoke();

        CheckForWalkbackScript(true);
    }

    /// <summary>
    ///     Checks for walkback script.
    /// </summary>
    public void CheckForWalkbackScript(bool startFromTown = false)
    {
        if (ScriptManager.Running || !Kernel.Bot.Running || DateTime.UtcNow < _nextDynamicRouteRetryUtc)
            return;

        _travellingToTrainingArea = true;
        _travelBuffTimer.Change(0, 1000);
        try
        {
            Invoke();
            if (Config.WalkScript != null && File.Exists(Config.WalkScript))
            {
                ScriptManager.Load(Config.WalkScript);
                ScriptManager.RunScript(useNearbyWaypoint: !startFromTown);
            }
            else if (Container.Bot.Area.Position.DistanceToPlayer() > 80
                && !TravelManager.Go(Container.Bot.Area.Position))
                ScheduleDynamicRouteRetry("NavData rotası bulunamadı");
        }
        finally
        {
            _travellingToTrainingArea = false;
            _travelBuffTimer.Change(Timeout.Infinite, Timeout.Infinite);
            Bundles.TravelBuff.Stop();
        }
    }

    /// <summary>
    /// Invalidates only a generated automatic route when the training target changes.
    /// User-authored walk scripts are deliberately left untouched.
    /// </summary>
    private void OnTrainingAreaChanged()
    {
        _townShoppingCompleted = false;
        _shoppingTargetKey = null;
        _dynamicRouteFailureCount = 0;
        _nextDynamicRouteRetryUtc = DateTime.MinValue;

        if (string.IsNullOrEmpty(_generatedDynamicScriptPath))
            return;

        if (ScriptManager.Running)
            ScriptManager.Stop();

        if (Config != null && string.Equals(Config.WalkScript, _generatedDynamicScriptPath, StringComparison.OrdinalIgnoreCase))
            Config.WalkScript = null;

        _generatedDynamicScriptPath = null;
        _travellingToTrainingArea = false;
        _travelBuffTimer.Change(Timeout.Infinite, Timeout.Infinite);
        Bundles.TravelBuff.Stop();
        Log.Notify("[Navigation] Kasılma alanı değişti; eski otomatik rota iptal edildi. Yeni koordinata göre rota hazırlanacak.");
    }

    private void ScheduleDynamicRouteRetry(string reason)
    {
        _dynamicRouteFailureCount = Math.Min(_dynamicRouteFailureCount + 1, 4);
        var retrySeconds = Math.Min(30, 5 * (1 << (_dynamicRouteFailureCount - 1)));
        _nextDynamicRouteRetryUtc = DateTime.UtcNow.AddSeconds(retrySeconds);

        Log.Warn(
            $"[Navigation] {reason}. Karakterin mevcut konumundan yeniden rota " +
            $"{retrySeconds} saniye sonra hesaplanacak."
        );
    }
}
