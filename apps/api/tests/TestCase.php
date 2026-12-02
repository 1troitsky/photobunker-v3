<?php
declare(strict_types=1);

namespace Tests;

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Testing\TestCase as Base;
use RuntimeException;

abstract class TestCase extends Base
{
    public function createApplication(): Application
    {
        $app = parent::createApplication();
        // RefreshDatabase runs after this hook. Check the effective Laravel
        // configuration, since a container can override phpunit.xml.
        $config = $app->make('config');
        $driver = $config->get('database.default');
        $database = $config->get("database.connections.$driver.database");
        $memory = $driver === 'sqlite' && $database === ':memory:';
        $ciPostgres = $driver === 'pgsql'
            && $config->get('database.connections.pgsql.host') === '127.0.0.1'
            && in_array($database, ['pb3_grace_ci', 'pb3_backup_status_ci', 'pb3_checkout_225'], true);

        if (!$app->environment('testing') || !($memory || $ciPostgres)) {
            throw new RuntimeException('PB3 feature tests require in-memory SQLite or an isolated CI database.');
        }

        return $app;
    }
}
